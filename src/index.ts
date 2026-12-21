export { RateLimiter } from "./limiter";

// The parts of the Durable Object namespace binding we use
interface LimiterNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string): Promise<Response> };
}

export interface Env {
  LIMITER: LimiterNamespace;
  ORIGIN_URL?: string; // API to protect; if empty we return a demo response
  ALLOWLIST?: string; // comma-separated client keys that skip the limit
  CAPACITY?: string;
  REFILL_PER_SEC?: string;
}

interface LimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  resetSec: number;
  capacity: number;
}

// Who is the client? Prefer an API key, fall back to the visitor's IP.
export function clientKey(request: Request): string {
  const apiKey = request.headers.get("x-api-key");
  if (apiKey) return `key:${apiKey}`;
  return `ip:${request.headers.get("cf-connecting-ip") ?? "unknown"}`;
}

// Standard headers so clients can back off politely (IETF RateLimit draft + Retry-After)
function limitHeaders(r: LimitResult): Record<string, string> {
  return {
    "RateLimit-Limit": String(r.capacity),
    "RateLimit-Remaining": String(r.remaining),
    "RateLimit-Reset": String(r.resetSec),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ status: "ok" });

    const key = clientKey(request);
    const allowlist = (env.ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean);

    let result: LimitResult | null = null;
    if (!allowlist.includes(key)) {
      const stub = env.LIMITER.get(env.LIMITER.idFromName(key));
      try {
        result = (await (await stub.fetch("https://limiter/take")).json()) as LimitResult;
      } catch (err) {
        // fail open: if the limiter has a problem, keep the API up rather than blocking everyone
        console.error(JSON.stringify({ msg: "limiter_error", key, err: String(err) }));
      }
    }

    if (result && !result.allowed) {
      console.log(JSON.stringify({ msg: "rate_limited", key, path: url.pathname }));
      return Response.json(
        { error: "Too Many Requests", retryAfterSec: result.retryAfterSec },
        { status: 429, headers: { ...limitHeaders(result), "Retry-After": String(result.retryAfterSec) } },
      );
    }

    // allowed: pass the request through to the protected API
    const upstream = env.ORIGIN_URL
      ? await fetch(new Request(env.ORIGIN_URL.replace(/\/$/, "") + url.pathname + url.search, request))
      : Response.json({ message: "hello from the edge", path: url.pathname });

    const response = new Response(upstream.body, upstream);
    if (result) for (const [k, v] of Object.entries(limitHeaders(result))) response.headers.set(k, v);
    return response;
  },
};
