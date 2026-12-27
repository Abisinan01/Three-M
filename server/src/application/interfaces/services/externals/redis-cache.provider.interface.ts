import { ICandle } from "@infrastructure/databases/mongo_db/models/interfaces/stocks/stock-candle-schema.interface";

export interface ICacheProvider {
    get(key: string): Promise<string | null>;
    set(key: string, value: string | number | ICandle, ttlSeconds: number): Promise<void>;
    setNX(
        key: string,
        value: string,
        ttlSeconds: number
    ): Promise<boolean>;

    /** Adds one to a counter that expires ttlSeconds after its first increment. */
    increment(key: string, ttlSeconds: number): Promise<number>;

    delete(
        key: string
    ): Promise<void>;
}