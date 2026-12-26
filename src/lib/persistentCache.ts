interface Entry<T> {
  value: T;
  expiresAt: number;
}

/**
 * A Map with expiry times that's saved to localStorage. If localStorage is
 * blocked or full, it still works in memory until the page reloads.
 */
export class PersistentCache<T> {
  private entries: Map<string, Entry<T>>;

  constructor(private storageKey: string, private maxEntries: number) {
    this.entries = this.load();
  }

  /** Returns undefined on a miss, because null can be a cached value. */
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number) {
    // Delete first so the key moves to the end and the oldest writes go first.
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    while (this.entries.size > this.maxEntries) {
      this.entries.delete(this.entries.keys().next().value!);
    }
    try {
      localStorage.setItem(this.storageKey, JSON.stringify([...this.entries]));
    } catch {
      // Storage is blocked or full, so this entry is only cached in memory.
    }
  }

  private load(): Map<string, Entry<T>> {
    try {
      const raw = localStorage.getItem(this.storageKey);
      return new Map(raw ? JSON.parse(raw) : []);
    } catch {
      return new Map();
    }
  }
}
