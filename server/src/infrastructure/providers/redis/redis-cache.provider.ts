import { ICacheProvider } from "@application/interfaces/services/externals/redis-cache.provider.interface";
import { redisClient } from "./redis.provider";

export class RedisCacheProvider implements ICacheProvider {
    async get(key: string): Promise<string | null> {
        return redisClient.get(key);
    }

    async set(key: string, value: string, ttlSeconds: number): Promise<void> {
        await redisClient.set(key, value, "EX", ttlSeconds);
    }

    async setNX(
        key: string,
        value: string,
        ttlSeconds: number
    ): Promise<boolean> {

        const result = await redisClient.set(
            key,
            value,
            "EX",
            ttlSeconds,
            "NX"//set only if key doesnt exists
        );

        return result === "OK";
    }

    async increment(key: string, ttlSeconds: number): Promise<number> {
        // One atomic step, so a counter can never be left without an expiry.
        const results = await redisClient
            .multi()
            .set(key, 0, "EX", ttlSeconds, "NX")
            .incr(key)
            .exec();
        const [error, count] = results?.[1] ?? [new Error("Redis transaction aborted"), 0];
        if (error) throw error;
        return Number(count);
    }

    async delete(
        key: string
    ): Promise<void> {

        await redisClient.del(key);
    }
}
