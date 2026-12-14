// Archive search holds placed rows until their source reports them gone. Keep recent
// acknowledgments so a stale head or in-flight page cannot put a deleted row back.
const RECENT_DELETION_LIMIT = 1024;
const deletedRows = new Set<string>();
const listeners = new Set<(key: string) => void>();

export function reportArchiveDeletion(key: string): void {
  if (deletedRows.has(key)) return;
  deletedRows.add(key);
  if (deletedRows.size > RECENT_DELETION_LIMIT) {
    const oldest = deletedRows.values().next();
    if (!oldest.done) deletedRows.delete(oldest.value);
  }
  for (const listener of listeners) listener(key);
}

export function isArchiveDeleted(key: string): boolean {
  return deletedRows.has(key);
}

export function onArchiveDeleted(listener: (key: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
