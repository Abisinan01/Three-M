type Entry = { value: string | Record<string, string>; expiresAt?: number };

/** In-memory stand-in for the ioredis commands the app uses, including expiry. */
class FakeRedis {
  private readonly store = new Map<string, Entry>();

  private read(key: string): Entry | undefined {
    const entry = this.store.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  private hash(key: string): Record<string, string> {
    const value = this.read(key)?.value;
    return value && typeof value === "object" ? value : {};
  }

  async hmset(key: string, fields: Record<string, unknown>) {
    const added = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v)]));
    this.store.set(key, { ...this.read(key), value: { ...this.hash(key), ...added } });
    return "OK";
  }

  async hset(key: string, field: string, value: string) {
    await this.hmset(key, { [field]: value });
    return 1;
  }

  async hgetall(key: string) {
    return { ...this.hash(key) };
  }

  async get(key: string) {
    const value = this.read(key)?.value;
    return typeof value === "string" ? value : null;
  }

  async setex(key: string, seconds: number, value: string) {
    this.store.set(key, { value, expiresAt: Date.now() + seconds * 1000 });
    return "OK";
  }

  multi() {
    const steps: (() => unknown)[] = [];
    const chain = {
      set: (key: string, value: unknown, _ex: "EX", seconds: number, _nx: "NX") => {
        steps.push(() => (this.read(key) ? null : this.setex(key, seconds, String(value))));
        return chain;
      },
      incr: (key: string) => {
        steps.push(() => {
          const entry = this.read(key) ?? { value: "0" };
          entry.value = String(Number(entry.value) + 1);
          this.store.set(key, entry);
          return Number(entry.value);
        });
        return chain;
      },
      exec: async () => steps.map((step) => [null, step()]),
    };
    return chain;
  }

  async expire(key: string, seconds: number | string) {
    const entry = this.read(key);
    if (!entry) return 0;
    entry.expiresAt = Date.now() + Number(seconds) * 1000;
    return 1;
  }

  async del(key: string) {
    return this.store.delete(key) ? 1 : 0;
  }

  clear() {
    this.store.clear();
  }
}

export const fakeRedis = new FakeRedis();
