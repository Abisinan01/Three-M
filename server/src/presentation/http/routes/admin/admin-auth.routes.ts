import { AdminAuthDTO } from "@application/dto/admin/admin-auth.dto";
import { ResendOtpDTO } from "@application/dto/auth/resend-otp.dto";
import { VerifyOtpDTO } from "@application/dto/auth/verify-otp.dto";
import { container } from "@infrastructure/inversify_di/container";
import { ADMIN_TYPES } from "@infrastructure/inversify_di/features/admin/admin.types";
import { validateDTO } from "@presentation/express/middlewares/validation-dto.middlewares";
import { AdminAuthRoutes } from "@shared/routes/admin.routes";
import type { AdminAuthController } from "@presentation/http/controllers/admin/admin-auth.controller";
import { Router } from "express";
import { EXTERNAL_TYPES } from "@infrastructure/inversify_di/features/external/external.types";
import type { ICacheProvider } from "@application/interfaces/services/externals/redis-cache.provider.interface";
import { rateLimit } from "@presentation/express/middlewares/rate-limit.middleware";

const router = Router();

const cache = container.get<ICacheProvider>(EXTERNAL_TYPES.RedisCacheProvider);
const limit = (name: string) => rateLimit(cache, { name, max: 10, windowSeconds: 15 * 60 });

const authController = container.get<AdminAuthController>(
  ADMIN_TYPES.AdminAuthController,
);

router.post(AdminAuthRoutes.AUTH, validateDTO(AdminAuthDTO), limit("admin-login"), authController.authentication.bind(authController));
router.post(AdminAuthRoutes.VERIFY_OTP, validateDTO(VerifyOtpDTO), limit("admin-otp"), authController.veirfyOtp.bind(authController));
router.post(AdminAuthRoutes.RESEND_OTP, validateDTO(ResendOtpDTO), authController.resendOtp.bind(authController));
router.post(AdminAuthRoutes.REFRESH_API, authController.refresh.bind(authController));


export default router;
