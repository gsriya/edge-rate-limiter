import { describe, expect, it } from "vitest";
import { take } from "../src/bucket";

describe("token bucket", () => {
  it("new client starts full and spends one token", () => {
    const d = take(undefined, 0, 5, 1);
    expect(d.allowed).toBe(true);
    expect(d.remaining).toBe(4);
  });

  it("blocks when empty and says when to retry", () => {
    let b;
    for (let i = 0; i < 3; i++) b = take(b, 0, 3, 0.5).bucket;
    const d = take(b, 0, 3, 0.5);
    expect(d.allowed).toBe(false);
    expect(d.retryAfterSec).toBe(2); // 1 token at 0.5/sec
  });

  it("refills over time but never above capacity", () => {
    const empty = { tokens: 0, updatedAt: 0 };
    expect(take(empty, 1500, 10, 2).remaining).toBe(2); // 3 tokens back, 1 spent
    expect(take(empty, 60_000, 10, 2).remaining).toBe(9); // capped at 10, 1 spent
  });

  it("ignores clocks going backwards", () => {
    const d = take({ tokens: 1, updatedAt: 5000 }, 4000, 10, 1);
    expect(d.allowed).toBe(true);
    expect(d.remaining).toBe(0);
  });

  it("supports expensive requests", () => {
    const d = take({ tokens: 2, updatedAt: 0 }, 0, 10, 1, 5);
    expect(d.allowed).toBe(false);
    expect(d.retryAfterSec).toBe(3);
  });
});
