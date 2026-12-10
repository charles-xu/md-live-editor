/**
 * Per-document serialized edit queue.
 *
 * Async work for one document must not interleave: two `applyEdit()` calls in
 * flight can each be computed against a stale snapshot of the TextDocument.
 * Adjacent, not-yet-started typing edits with the same renderer generation and
 * base version are coalesced; explicit operations and barriers never are.
 * A failed task must not poison the queue.
 */

export interface QueuedTask {
  kind: 'typing' | 'explicit';
  generation: string;
  baseVersion: number;
  run: () => PromiseLike<boolean>;
}

export class EditCoordinator {
  private queue: Promise<unknown> = Promise.resolve();
  private pendingTyping: QueuedTask | undefined;

  constructor(private readonly onCoalesced?: (task: QueuedTask) => void) {}

  enqueue(task: QueuedTask): Promise<boolean> {
    if (task.kind === 'typing') {
      if (
        this.pendingTyping &&
        this.pendingTyping.generation === task.generation &&
        this.pendingTyping.baseVersion === task.baseVersion
      ) {
        const replaced = this.pendingTyping;
        this.pendingTyping = task;
        // The superseded edit is answered by the caller that owns it.
        this.onCoalesced?.(replaced);
        return Promise.resolve(true);
      }
      this.pendingTyping = task;
    }

    const operation = this.queue.then(async () => {
      if (task.kind === 'typing' && this.pendingTyping === task) this.pendingTyping = undefined;
      try {
        return await task.run();
      } catch {
        return false;
      }
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  /** Drain everything queued so far; used as the save boundary. */
  flush(): Promise<unknown> {
    return this.queue.catch(() => undefined);
  }
}
