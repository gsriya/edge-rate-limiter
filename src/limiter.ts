import { take, type Bucket } from "./bucket";

// Minimal shape of Durable Object storage that we use (makes it easy to fake in tests)
export interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export interface LimiterState {
  storage: Storage;
}

// One Durable Object per client key. Durable Objects run single-threaded,
// so two requests from the same client can never race on the same bucket.
export class RateLimiter {
  constructor(
    private state: LimiterState,
    private env: { CAPACITY?: string; REFILL_PER_SEC?: string },
  ) {}

  async fetch(request: Request): Promise<Response> {
    const capacity = Number(this.env.CAPACITY ?? 10);
    const refill = Number(this.env.REFILL_PER_SEC ?? 1);
    const cost = Number(new URL(request.url).searchParams.get("cost") ?? 1);

    const bucket = await this.state.storage.get<Bucket>("bucket");
    const decision = take(bucket, Date.now(), capacity, refill, cost);
    await this.state.storage.put("bucket", decision.bucket);

    return Response.json({ ...decision, capacity });
  }
}
