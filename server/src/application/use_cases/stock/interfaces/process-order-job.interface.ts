export interface IProcessOrderJobUseCase {
    execute(jobName: string, orderId: string, isLastAttempt?: boolean): Promise<void>;
}
