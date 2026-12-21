// Token bucket: each client gets `capacity` tokens, refilled at `refillPerSec`.
// Each request spends one token. No tokens left = request is rejected.

export interface Bucket {
  tokens: number;
  updatedAt: number; // ms since epoch
}

export interface Decision {
  allowed: boolean;
  bucket: Bucket;
  remaining: number;
  retryAfterSec: number; // how long until 1 token is back (0 if allowed)
  resetSec: number; // how long until the bucket is full again
}

export function take(
  bucket: Bucket | undefined,
  now: number,
  capacity: number,
  refillPerSec: number,
  cost = 1,
): Decision {
  // new client starts with a full bucket
  const prev = bucket ?? { tokens: capacity, updatedAt: now };

  // refill for the time that passed (clock can go backwards slightly between machines)
  const elapsedSec = Math.max(0, now - prev.updatedAt) / 1000;
  let tokens = Math.min(capacity, prev.tokens + elapsedSec * refillPerSec);

  const allowed = tokens >= cost;
  if (allowed) tokens -= cost;

  const missingForOne = allowed ? 0 : cost - tokens;
  return {
    allowed,
    bucket: { tokens, updatedAt: now },
    remaining: Math.floor(tokens),
    retryAfterSec: Math.ceil(missingForOne / refillPerSec),
    resetSec: Math.ceil((capacity - tokens) / refillPerSec),
  };
}
