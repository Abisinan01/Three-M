import { inject, injectable } from "inversify";
import { INavAllocateUseCase } from "./interfaces/nav-allocate-usecase.interface";
import { IInvestmentRepository } from "@application/interfaces/repositories/feature/investment-repository.interface";
import { getDateInIndia } from "@shared/utils/mutual-fund/nav-allocation-utils";
import { InvestmentEntity } from "@domain/entities/mutual-fund/investment.entity";
import { ISipInstallmentRepository } from "@application/interfaces/repositories/feature/sip-intallment-repository.interface";
import { InvestmentType } from "@domain/enum/funds/investment.enums";
import { logger } from "@infrastructure/providers/logger/pino.logger";
import { MUTUAL_FUND_TYPES } from "@infrastructure/inversify_di/features/mutual-fund/mutual-fund.types";
import { SIP_TYPES } from "@infrastructure/inversify_di/features/sip/sip.types";
import { IPortfolioService } from "@application/services/portfolio/interfaces/portfolio.service.interface";
import { IMutualFundRepository } from "@application/interfaces/repositories/feature/mutual-fund-repository.interface";
import { AssetType } from "@domain/entities/portfolio/enum/asset-type";
import { PORTFOLIO_TYPES } from "@infrastructure/inversify_di/features/portfolio/portfolio.types";
import mongoose from "mongoose";
import { IMutualFundNavUpdateProvider } from "@application/interfaces/services/externals/mutual-fund-nav-update-provider.interface";

@injectable()
export class NavAllocateUseCase implements INavAllocateUseCase {

    constructor(
        @inject(MUTUAL_FUND_TYPES.InvestmentRepository) private readonly _investmentRepository: IInvestmentRepository,
        @inject(MUTUAL_FUND_TYPES.NavUpdateProvider) private readonly _navProvider: IMutualFundNavUpdateProvider,
        @inject(SIP_TYPES.SipInstallmentRepository) private readonly _sipInstallmentRepository: ISipInstallmentRepository,
        @inject(PORTFOLIO_TYPES.PortfolioService) private readonly _portfolioService: IPortfolioService,
        @inject(MUTUAL_FUND_TYPES.MutualFundRepository) private readonly _mutualFundRepository: IMutualFundRepository,
    ) { }
    async execute(): Promise<void> {
        const investments = await this._investmentRepository.findInitiatedFunds();
        if (!investments || investments.length === 0) return;

        for (const investment of investments) {
            const session = await mongoose.startSession();
            try {
                // The first NAV on or after the investment day: none is published at weekends and on holidays.
                const investedOn = getDateInIndia(investment.createdAt);
                const navs = await this._navProvider.fetchNavHistories(investment.schemeCode);
                const [nav] = navs
                    .filter((item) => item.navDate >= investedOn)
                    .sort((a, b) => a.navDate.localeCompare(b.navDate));
                if (!nav) {
                    logger.info(`No NAV published since ${investedOn} for scheme ${investment.schemeCode}`);
                    continue;
                }

                const fund = await this._mutualFundRepository.findBySchemeCode(investment.schemeCode);
                if (!fund) {
                    throw new Error(`Fund not found for scheme code: ${investment.schemeCode}`);
                }

                const allotted = InvestmentEntity.allotNav(investment, {
                    nav: nav.nav,
                    navDate: new Date(nav.navDate),
                });

                await session.withTransaction(async () => {
                    const isAllotted = await this._investmentRepository.allotNav({
                        investmentId: investment.id as string,
                        nav: allotted.nav as number,
                        navDate: allotted.navDate as Date,
                        units: allotted.units as number,
                    }, session);
                    if (!isAllotted) return; // Another run got there first.

                    if (investment.investmentType === InvestmentType.SIP) {
                        await this._sipInstallmentRepository.updateInstallment(
                            investment.sipInstallmentId as string,
                            allotted.units as number,
                            allotted.nav as number,
                            session
                        );
                    }

                    await this._portfolioService.updateOrCreatePortfolio(
                        investment.userId,
                        fund.id as string,
                        AssetType.MUTUAL_FUND,
                        investment.amount,
                        allotted.nav as number,
                        session
                    );
                });

            } catch (error) {
                console.error(
                    `[NAV-ALLOCATION] Failed for investment ${investment.id}`,
                    error
                );
            } finally {
                await session.endSession();
            }
        }
    }
}
