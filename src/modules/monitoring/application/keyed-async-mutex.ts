/**
 * Per-partition async mutex supporting deadlock-free multi-key acquisition.
 * Independent partitions run concurrently without blocking each other.
 */
export class KeyedAsyncMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async runExclusive<T>(
    keys: readonly string[],
    fn: () => Promise<T>,
  ): Promise<T> {
    const uniqueSorted = [...new Set(keys)].sort((a, b) => a.localeCompare(b));
    if (uniqueSorted.length === 0) {
      return fn();
    }

    const predecessors: Promise<void>[] = [];
    const releases: Array<() => void> = [];

    for (const key of uniqueSorted) {
      const prev = this.tails.get(key) ?? Promise.resolve();
      predecessors.push(prev);
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tailPromise = prev.then(() => current);
      this.tails.set(key, tailPromise);
      releases.push(() => {
        release();
        if (this.tails.get(key) === tailPromise) {
          this.tails.delete(key);
        }
      });
    }

    await Promise.all(predecessors);
    try {
      return await fn();
    } finally {
      for (const rel of releases) {
        rel();
      }
    }
  }
}
