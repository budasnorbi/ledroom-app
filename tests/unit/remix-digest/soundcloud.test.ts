import { describe, expect, it } from "vitest";
import { rateLimitWaitMs } from "@backend/nest/features/remix-digest/soundcloud/soundcloud.service";

const res = (headers: Record<string, string>) =>
  ({ headers: new Headers(headers) }) as unknown as Response;

describe("rateLimitWaitMs", () => {
  it("uses Retry-After seconds", () => {
    expect(rateLimitWaitMs(res({ "Retry-After": "30" }))).toBe(30_000);
  });

  it("prefers Retry-After over X-Ratelimit-Reset", () => {
    expect(
      rateLimitWaitMs(
        res({ "Retry-After": "5", "X-Ratelimit-Reset": String(Math.floor(Date.now() / 1000) + 60) })
      )
    ).toBe(5_000);
  });

  it("falls back to X-Ratelimit-Reset epoch seconds", () => {
    const reset = Math.floor(Date.now() / 1000) + 20;
    const wait = rateLimitWaitMs(res({ "X-Ratelimit-Reset": String(reset) }));
    expect(wait).not.toBeNull();
    expect(wait!).toBeGreaterThanOrEqual(15_000);
    expect(wait!).toBeLessThanOrEqual(21_000);
  });

  it("never waits less than the normal throttle gap", () => {
    expect(rateLimitWaitMs(res({ "Retry-After": "0" }))).toBe(1100);
    expect(
      rateLimitWaitMs(res({ "X-Ratelimit-Reset": String(Math.floor(Date.now() / 1000) - 999) }))
    ).toBe(1100);
  });

  it("returns null when no usable header is present", () => {
    expect(rateLimitWaitMs(res({}))).toBeNull();
    expect(rateLimitWaitMs(res({ "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" }))).toBeNull();
  });
});
