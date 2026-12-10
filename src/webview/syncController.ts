/**
 * Renderer-side half of the document sync contract.
 *
 * Rules that keep the two sides honest:
 *  - at most ONE emitted edit may be unacknowledged at a time;
 *  - serialization is never done inside a keystroke callback - a timer owns it;
 *  - the first change after idle flushes with zero delay, because a webview that
 *    is being closed never gets to deliver its messages, and VS Code must see a
 *    dirty TextDocument before the tab disappears;
 *  - later changes in the same burst are debounced;
 *  - Ctrl+S is a BARRIER, not a message: the save must not reach VS Code until
 *    every queued edit has been acknowledged, or the file is written from a
 *    stale buffer and the newest keystrokes land after the save.
 */
import { PROTOCOL_VERSION, type EditAck, type EditMessage, type EditReason } from '../shared/protocol';

export type Send = (message: EditMessage) => void;

const BURST_DEBOUNCE_MS = 400;

export class DocumentSyncController {
  private localRevision = 0;
  private documentVersion = 0;
  private pending: { editId: string; reason: EditReason } | null = null;
  private dirtyWhilePending = false;
  private timer: number | undefined;
  private applyingFromHost = false;
  private saveRequested = false;
  private retries = 0;

  constructor(
    private readonly viewGeneration: string,
    private readonly serialize: () => string,
    private readonly send: Send,
    private readonly onOutOfSync: (detail: string) => void,
    private readonly onSaveReady: () => void
  ) {}

  get baseDocumentVersion(): number {
    return this.documentVersion;
  }

  /** Called from the editor's `update` handler. */
  markDirty(): void {
    if (this.applyingFromHost) return;
    if (this.pending) {
      this.dirtyWhilePending = true;
      return;
    }
    const idle = this.timer === undefined;
    this.cancelTimer();
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.flush('typing');
    }, idle ? 0 : BURST_DEBOUNCE_MS);
  }

  /**
   * Ctrl+S entry point. Returns immediately; the host is told to save only once
   * the pipeline is empty.
   */
  requestSave(): void {
    this.saveRequested = true;
    this.settle();
  }

  flush(reason: EditReason): void {
    this.cancelTimer();
    if (this.pending) {
      if (reason === 'save-policy') this.dirtyWhilePending = true;
      return;
    }
    const content = this.serialize();
    this.localRevision += 1;
    const editId = `edit-${this.localRevision}-${Math.random().toString(36).slice(2, 8)}`;
    this.pending = { editId, reason };
    this.send({
      type: 'edit',
      protocolVersion: PROTOCOL_VERSION,
      editId,
      viewGeneration: this.viewGeneration,
      localRevision: this.localRevision,
      baseDocumentVersion: this.documentVersion,
      content,
      editReason: reason,
    });
  }

  handleAck(ack: EditAck): void {
    if (!this.pending || this.pending.editId !== ack.editId) return; // stale
    this.pending = null;
    this.documentVersion = ack.documentVersion;

    if (!ack.accepted) {
      this.retries += 1;
      if (this.retries > 2) {
        this.saveRequested = false;
        this.onOutOfSync('The editor could not write its changes back to the document.');
        return;
      }
      window.setTimeout(() => this.settle(), 150 * this.retries);
      return;
    }

    this.retries = 0;
    this.settle();
  }

  /**
   * Push queued work out, and fire the save once nothing is left in flight.
   * `dirtyWhilePending` and a live timer both count as "work remains".
   */
  private settle(): void {
    if (this.pending) return;
    if (this.dirtyWhilePending) {
      this.dirtyWhilePending = false;
      this.flush('typing');
      return;
    }
    if (this.timer !== undefined) return; // a burst is still coalescing
    if (this.saveRequested) {
      this.saveRequested = false;
      this.onSaveReady();
    }
  }

  /**
   * Apply content the host owns. Suppressed so the resulting `update` event is
   * not read as a new edit - that loop is what makes naive implementations
   * oscillate and reset the caret.
   */
  applyFromHost(content: string, documentVersion: number, apply: (content: string) => void): void {
    this.cancelTimer();
    this.applyingFromHost = true;
    try {
      apply(content);
    } finally {
      this.applyingFromHost = false;
    }
    this.documentVersion = documentVersion;
    // An external change invalidates any save that was waiting on our pipeline.
    if (this.saveRequested) {
      this.saveRequested = false;
      this.onSaveReady();
    }
  }

  isApplyingFromHost(): boolean {
    return this.applyingFromHost;
  }

  hasPendingEdit(): boolean {
    return this.pending !== null;
  }

  /** Teardown: content must leave even though the panel may die mid-flight. */
  pendingForTeardown(): { content: string; localRevision: number; baseDocumentVersion: number } | null {
    if (!this.pending && this.timer === undefined && !this.dirtyWhilePending) return null;
    this.cancelTimer();
    return {
      content: this.serialize(),
      localRevision: this.localRevision,
      baseDocumentVersion: this.documentVersion,
    };
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
