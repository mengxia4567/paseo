import equal from "fast-deep-equal";
import { parseSessionOrganization, type SessionOrganization } from "./session-organization";

export type SessionOrganizationUpdate =
  | SessionOrganization
  | ((state: SessionOrganization) => SessionOrganization);

export interface SessionOrganizationQueueClient {
  /** Raw value of `paseo.sessionOrganization` currently held by the workspace store. */
  readRaw: () => unknown;
  /** Fetch the authoritative raw value from the host after a metadata conflict. */
  fetchRaw: () => Promise<unknown>;
  /** Write with a CAS expectation and resolve to the stored raw metadata value. */
  write: (next: SessionOrganization, expected: unknown) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

export interface SessionOrganizationQueueSnapshot {
  /** Optimistic state while edits are pending or the store is catching up; null when idle. */
  state: SessionOrganization | null;
  pending: boolean;
  repairRequired: boolean;
}

interface PendingWrite {
  reducer: (state: SessionOrganization) => SessionOrganization;
  resolve: (saved: boolean) => void;
}

const MAX_CONFLICT_RETRIES = 3;
const EMPTY_ORGANIZATION: SessionOrganization = { groups: [], pinned: [] };
const CAS_CONFLICT_PATTERN = /metadata changed/i;

function isCasConflict(error: unknown): boolean {
  if (error && typeof error === "object" && "code" in error) {
    if ((error as { code?: unknown }).code === "metadata_changed") return true;
  }
  return error instanceof Error && CAS_CONFLICT_PATTERN.test(error.message);
}

function mergeGroupsPreservingExtras(
  currentGroups: SessionOrganization["groups"],
  nextGroups: SessionOrganization["groups"],
): SessionOrganization["groups"] {
  const currentById = new Map(currentGroups.map((group) => [group.id, group]));
  return nextGroups.map((group) => {
    const existing = currentById.get(group.id);
    if (!existing) return { ...group, members: [...group.members] };
    return {
      ...group,
      ...existing,
      id: group.id,
      name: group.name,
      members: [...group.members],
    };
  });
}

/**
 * Reducers are the source of truth for replays. A snapshot update (from a caller that computed
 * `{ ...state, pinned: next }`) only touches the fields that actually changed, so replaying it on
 * fresh metadata after a conflict keeps unrelated external edits.
 */
function deriveReducer(
  update: SessionOrganizationUpdate,
  current: SessionOrganization,
): (state: SessionOrganization) => SessionOrganization {
  if (typeof update === "function") return update;
  const groupsChanged = !equal(update.groups, current.groups);
  const pinnedChanged = !equal(update.pinned, current.pinned);
  if (!groupsChanged && !pinnedChanged) return (state) => state;
  return (state) => ({
    ...state,
    ...(groupsChanged ? { groups: mergeGroupsPreservingExtras(state.groups, update.groups) } : {}),
    ...(pinnedChanged ? { pinned: [...update.pinned] } : {}),
  });
}

/**
 * Serial mutation queue for one workspace's session organization metadata.
 *
 * Edits are applied to an optimistic state immediately and coalesced into the next write. A
 * conflict-driven retry fetches fresh metadata, replays every pending reducer on top of it, and
 * sends the new expected value. Callers never drop a second edit because a first write is busy.
 */
export class SessionOrganizationQueue {
  private observedRaw: unknown = null;
  private baseState: SessionOrganization = EMPTY_ORGANIZATION;
  private baseKnown = false;
  private repairRequired = false;
  private pending: PendingWrite[] = [];
  private optimistic: SessionOrganization | null = null;
  private inFlight = false;
  private staleRaws: unknown[] = [];
  private listeners = new Set<() => void>();
  private snapshot: SessionOrganizationQueueSnapshot = {
    state: null,
    pending: false,
    repairRequired: false,
  };

  constructor(private readonly client: SessionOrganizationQueueClient) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SessionOrganizationQueueSnapshot => this.snapshot;

  observeRaw(raw: unknown): void {
    const parsed = parseSessionOrganization(raw);
    if (parsed.status === "repair") {
      this.observedRaw = raw;
      this.repairRequired = true;
      if (!this.inFlight) this.failPending();
      this.publish();
      return;
    }

    if (!this.inFlight && this.pending.length === 0) {
      if (this.staleRaws.some((stale) => equal(stale, raw))) {
        this.staleRaws = this.staleRaws.filter((stale) => !equal(stale, raw));
        this.publish();
        return;
      }
      this.observedRaw = raw;
      this.repairRequired = false;
      this.baseState = parsed.state;
      this.baseKnown = true;
      if (this.optimistic) {
        if (equal(this.optimistic, parsed.state)) {
          this.optimistic = null;
          this.staleRaws = [];
        } else {
          // An external edit replaced the record; accept the authoritative value.
          this.optimistic = null;
          this.staleRaws = [];
        }
      }
    } else if (!this.inFlight) {
      // Pending edits have not started writing yet, so the incoming record is still the base.
      this.observedRaw = raw;
      this.repairRequired = false;
      this.baseState = parsed.state;
      this.baseKnown = true;
    }
    this.publish();
  }

  enqueue(update: SessionOrganizationUpdate): Promise<boolean> {
    const currentRaw = this.client.readRaw();
    if (parseSessionOrganization(currentRaw).status === "repair") {
      this.observedRaw = currentRaw;
      this.repairRequired = true;
      this.failPending();
      this.publish();
      return Promise.resolve(false);
    }
    if (!this.baseKnown || this.repairRequired) this.observeRaw(currentRaw);
    if (this.repairRequired) return Promise.resolve(false);
    const current = this.optimistic ?? this.baseState;
    const reducer = deriveReducer(update, current);
    const next = reducer(current);
    if (equal(next, current)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      this.pending.push({ reducer, resolve });
      this.optimistic = next;
      this.publish();
      void this.drain();
    });
  }

  dispose(): void {
    this.failPending();
    this.listeners.clear();
  }

  private async drain(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      while (this.pending.length > 0 && !this.repairRequired) {
        await this.flushPending();
      }
      if (this.pending.length > 0 && this.repairRequired) this.failPending();
    } finally {
      this.inFlight = false;
      this.publish();
    }
  }

  private async flushPending(): Promise<void> {
    let retries = 0;
    while (this.pending.length > 0) {
      if (this.repairRequired) {
        this.failPending();
        return;
      }
      const batch = this.pending.slice();
      let target: SessionOrganization;
      try {
        target = batch.reduce((state, operation) => operation.reducer(state), this.baseState);
      } catch (error) {
        this.failPending(error);
        return;
      }
      const expected = this.observedRaw;
      try {
        const storedRaw = await this.client.write(target, expected);
        this.commitBatch(batch, target, expected, storedRaw);
        retries = 0;
      } catch (error) {
        if (!isCasConflict(error) || retries >= MAX_CONFLICT_RETRIES) {
          this.failPending(error);
          return;
        }
        retries += 1;
        if (!(await this.refreshAfterConflict())) return;
      }
    }
  }

  private commitBatch(
    batch: PendingWrite[],
    target: SessionOrganization,
    expected: unknown,
    storedRaw: unknown,
  ): void {
    this.staleRaws = [...this.staleRaws.slice(-3), expected];
    this.baseState = target;
    this.baseKnown = true;
    if (storedRaw !== undefined) this.observedRaw = storedRaw;
    this.pending.splice(0, batch.length);
    for (const operation of batch) operation.resolve(true);
    this.optimistic = this.pending.length
      ? this.pending.reduce((state, operation) => operation.reducer(state), this.baseState)
      : this.baseState;
  }

  private async refreshAfterConflict(): Promise<boolean> {
    try {
      const freshRaw = await this.client.fetchRaw();
      const parsed = parseSessionOrganization(freshRaw);
      if (parsed.status === "repair") {
        this.observedRaw = freshRaw;
        this.repairRequired = true;
        this.failPending();
        return false;
      }
      this.observedRaw = freshRaw;
      this.baseState = parsed.state;
      this.baseKnown = true;
      return true;
    } catch (error) {
      this.failPending(error);
      return false;
    }
  }

  private failPending(error?: unknown): void {
    if (error !== undefined) this.client.onError?.(error);
    const operations = this.pending;
    this.pending = [];
    for (const operation of operations) operation.resolve(false);
    this.optimistic = this.baseKnown ? this.baseState : null;
  }

  private publish(): void {
    const next: SessionOrganizationQueueSnapshot = {
      state: this.optimistic,
      pending: this.inFlight || this.pending.length > 0,
      repairRequired: this.repairRequired,
    };
    if (
      equal(next.state, this.snapshot.state) &&
      next.pending === this.snapshot.pending &&
      next.repairRequired === this.snapshot.repairRequired
    ) {
      return;
    }
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}
