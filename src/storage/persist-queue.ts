type Pending<T> = { value: T; timer: ReturnType<typeof setTimeout> };

/**
 * Coalesces frequent saves per id. The first `schedule` starts the timer and later calls only
 * replace the value, so a record that changes every few hundred ms is still written once per delay.
 */
export class PersistQueue<T extends { id: string }> {
  private readonly pending = new Map<string, Pending<T>>();

  constructor(
    private readonly write: (value: T) => Promise<void>,
    private readonly delayMs: number,
  ) {}

  schedule(value: T, delayMs = this.delayMs): void {
    const prev = this.pending.get(value.id);
    if (prev) {
      prev.value = value;
      return;
    }
    const timer = setTimeout(() => {
      void this.flush(value.id).catch(() => undefined);
    }, Math.max(0, delayMs));
    this.pending.set(value.id, { value, timer });
  }

  async now(value: T): Promise<void> {
    this.cancel(value.id);
    await this.write(value);
  }

  async flush(id: string): Promise<void> {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    await this.write(entry.value);
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.pending.keys()].map((id) => this.flush(id)));
  }

  cancel(id: string): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
  }

  get size(): number {
    return this.pending.size;
  }
}
