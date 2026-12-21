import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { clientKey, type Env } from "../src/index";
import { RateLimiter } from "../src/limiter";

// In-memory stand-in for the Durable Object namespace: one RateLimiter per name
function fakeEnv(extra: Partial<Env> = {}): Env {
  const objects = new Map<string, RateLimiter>();
  const vars = { CAPACITY: "3", REFILL_PER_SEC: "1", ...extra };
  return {
    ...vars,
    LIMITER: {
      idFromName: (name: string) => name,
      get: (id: unknown) => {
        const name = id as string;
        if (!objects.has(name)) {
          const data = new Map<string, unknown>();
          const storage = {
            get: async <T>(k: string) => data.get(k) as T | undefined,
            put: async <T>(k: string, v: T) => void data.set(k, v),
          };
          objects.set(name, new RateLimiter({ storage }, vars));
        }
        return { fetch: (input: string) => objects.get(name)!.fetch(new Request(input)) };
      },
    },
  } as Env;
}

const req = (ip = "1.2.3.4", path = "/api/orders", headers: Record<string, string> = {}) =>
  new Request(`https://example.com${path}`, { headers: { "cf-connecting-ip": ip, ...headers } });

describe("worker", () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  it("lets requests through with rate-limit headers", async () => {
    const res = await worker.fetch(req(), fakeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("RateLimit-Limit")).toBe("3");
    expect(res.headers.get("RateLimit-Remaining")).toBe("2");
  });

  it("returns 429 with Retry-After once the bucket is empty", async () => {
    const env = fakeEnv();
    for (let i = 0; i < 3; i++) await worker.fetch(req(), env);
    const res = await worker.fetch(req(), env);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("1");
    expect(await res.json()).toMatchObject({ error: "Too Many Requests" });
  });

  it("refills after waiting", async () => {
    const env = fakeEnv();
    for (let i = 0; i < 4; i++) await worker.fetch(req(), env);
    vi.advanceTimersByTime(1000);
    expect((await worker.fetch(req(), env)).status).toBe(200);
  });

  it("keeps clients separate", async () => {
    const env = fakeEnv();
    for (let i = 0; i < 4; i++) await worker.fetch(req("1.1.1.1"), env);
    expect((await worker.fetch(req("8.8.8.8"), env)).status).toBe(200);
  });

  it("uses the API key before the IP", () => {
    expect(clientKey(req("1.1.1.1", "/", { "x-api-key": "abc" }))).toBe("key:abc");
    expect(clientKey(req("1.1.1.1"))).toBe("ip:1.1.1.1");
  });

  it("never limits allowlisted clients", async () => {
    const env = fakeEnv({ ALLOWLIST: "ip:9.9.9.9" });
    for (let i = 0; i < 10; i++) expect((await worker.fetch(req("9.9.9.9"), env)).status).toBe(200);
  });

  it("fails open if the limiter breaks", async () => {
    const env = fakeEnv();
    env.LIMITER.get = () => ({ fetch: async () => { throw new Error("boom"); } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await worker.fetch(req(), env)).status).toBe(200);
  });

  it("health check skips the limiter", async () => {
    const env = fakeEnv();
    for (let i = 0; i < 10; i++) expect((await worker.fetch(req("1.1.1.1", "/health"), env)).status).toBe(200);
  });

  it("forwards allowed requests to the origin", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (r: Request) => { seen.push(r.url); return new Response("origin ok"); });
    const res = await worker.fetch(req("1.2.3.4", "/api/orders?page=2"), fakeEnv({ ORIGIN_URL: "https://api.example.org/" }));
    expect(await res.text()).toBe("origin ok");
    expect(seen).toEqual(["https://api.example.org/api/orders?page=2"]);
    expect(res.headers.get("RateLimit-Remaining")).toBe("2");
    vi.unstubAllGlobals();
  });
});
