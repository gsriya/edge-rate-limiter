# Edge Rate Limiter

A **Cloudflare Worker** that puts rate limiting in front of any API, with no change to the API itself. Each client gets a token bucket stored in a **Durable Object**. When a client sends too many requests, it gets a proper `429 Too Many Requests` with `Retry-After` and standard `RateLimit-*` headers, so well-behaved clients know exactly when to come back.

![CI](https://github.com/gsriya/edge-rate-limiter/actions/workflows/ci.yml/badge.svg)

## The problem

Most student and side-project APIs have no rate limiting at all. People have "learned to live with" one noisy script or scraper slowing everything down, or running up a cloud bill. Adding limits normally means changing the backend, adding Redis and redeploying. With a Worker in front, the limit runs at the edge, before traffic ever reaches the origin.

## How it works

```
client ──► Worker (edge) ──► Durable Object "ip:1.2.3.4"  (token bucket)
              │                     │
              │◄── allowed? ────────┘
              ├── yes ─► forward to ORIGIN_URL, add RateLimit-* headers
              └── no ──► 429 + Retry-After
```

- **Who is the client?** The `x-api-key` header if there is one, otherwise the visitor IP from `CF-Connecting-IP`.
- **Token bucket** (`src/bucket.ts`): `CAPACITY` tokens per client, refilled at `REFILL_PER_SEC`. This allows short bursts but caps the steady rate. It is a pure function, so it is easy to test.
- **Durable Object per client** (`src/limiter.ts`): a Durable Object processes one request at a time, so two requests from the same client can't both spend the "last" token. That's why it uses a Durable Object, not Workers KV (KV is eventually consistent, which would let bursts slip through).
- **Fails open:** if the limiter errors, the request is still served and the error is logged. A limiter bug should never take the API down.
- **Allowlist:** trusted clients (`ALLOWLIST="ip:…,key:…"`) skip the limit. `/health` is never limited.
- **Structured logs:** JSON log lines for rate-limited requests and limiter errors, ready for Workers Logs.

## Run it

```bash
npm install
npm test           # 14 tests
npm run typecheck
npx wrangler dev   # local Worker on http://localhost:8787
```

Try it: `for i in $(seq 1 12); do curl -s -o /dev/null -w "%{http_code}\n" localhost:8787/api; done`. The first 10 calls return 200, then 429.

To protect a real API, set `ORIGIN_URL` in `wrangler.toml` and run `npx wrangler deploy`.

## Tests

`vitest` covers:
- the bucket maths: refill, capacity cap, clock going backwards, and expensive requests that cost more than one token
- the Worker: 200 with headers, 429 with `Retry-After`, refill after waiting, separate clients, API key before IP, allowlist, fail-open, `/health`, and forwarding to the origin with the path and query intact

GitHub Actions runs the tests, the type check and a `wrangler deploy --dry-run` build on every push.

## What I'd add next

- Per-route limits (for example, stricter on `/login` than on `/search`)
- A sliding-window option next to the token bucket
- Analytics Engine metrics: requests allowed and blocked per client, per minute
- Hand the decision to Cloudflare's built-in Rate Limiting rules for simple cases, and keep this Worker for custom logic (API-key tiers, request cost)

## Use of AI tools

I used an AI assistant to move faster on boilerplate and to review edge cases. I checked every behaviour with a test before trusting it.

## Tech

TypeScript · Cloudflare Workers · Durable Objects · Wrangler · Vitest · GitHub Actions
