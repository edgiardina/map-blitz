import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersistentCache } from "@/lib/persistentCache";

describe("PersistentCache", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps values, including null, across page loads", () => {
    const first = new PersistentCache<number | null>("t", 10);
    first.set("a", 1, 1000);
    first.set("b", null, 1000);

    const second = new PersistentCache<number | null>("t", 10);
    expect(second.get("a")).toBe(1);
    expect(second.get("b")).toBeNull();
    expect(second.get("c")).toBeUndefined();
  });

  it("expires entries", () => {
    const cache = new PersistentCache<number>("t", 10);
    cache.set("a", 1, 1000);
    vi.advanceTimersByTime(1000);
    expect(cache.get("a")).toBeUndefined();
  });

  it("drops the oldest entries over the limit", () => {
    const cache = new PersistentCache<number>("t", 2);
    cache.set("a", 1, 1000);
    cache.set("b", 2, 1000);
    cache.set("a", 3, 1000);
    cache.set("c", 4, 1000);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(3);
    expect(cache.get("c")).toBe(4);
  });

  it("starts empty when the stored data is corrupt", () => {
    localStorage.setItem("t", "{nope");
    expect(new PersistentCache<number>("t", 2).get("a")).toBeUndefined();
  });

  it("still works when localStorage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const cache = new PersistentCache<number>("t", 2);
    cache.set("a", 1, 1000);
    expect(cache.get("a")).toBe(1);
  });
});
