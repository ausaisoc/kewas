type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export class WorkerBridge {
  private seq = 1;
  private pending = new Map<string, Pending>();

  constructor(private readonly worker: Worker) {
    worker.onmessage = (event: MessageEvent) => {
      const { type, id, payload } = event.data as { type: string; id?: string; payload?: unknown };
      if (!id) return;
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      if (type === 'ERROR') waiter.reject(new Error(String(payload)));
      else waiter.resolve(payload);
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || 'Worker error');
      for (const waiter of this.pending.values()) waiter.reject(error);
      this.pending.clear();
    };
  }

  request<T>(type: string, payload: unknown = {}, transfer: Transferable[] = []): Promise<T> {
    const id = String(this.seq++);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.worker.postMessage({ type, id, payload }, transfer);
    });
  }

  dispose(): void {
    this.worker.terminate();
    const error = new Error('Worker stopped');
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
}
