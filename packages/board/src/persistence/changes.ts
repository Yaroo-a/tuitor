// Revision counter behind "is there anything unsaved" (BOARD-12). No timers: the host decides
// when to write.

export class ChangeTracker {
  private current = 0;
  private saved = 0;
  private readonly listeners = new Set<() => void>();

  get revision(): number {
    return this.current;
  }

  get dirty(): boolean {
    return this.current > this.saved;
  }

  touch(): void {
    this.current++;
    for (const listener of this.listeners) listener();
  }

  /** The board was replaced by what is on disk: a new revision, already saved. */
  reset(): void {
    this.saved = this.current + 1;
    this.touch();
  }

  /** Everything up to `revision` is on disk; later changes stay unsaved. */
  markSaved(revision: number): void {
    this.saved = Math.max(this.saved, Math.min(revision, this.current));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
