import type { Logger } from "pino";

import type { ExpectedArchive } from "./agent/agent-manager.js";
import type { StoredAgentRecord } from "./agent/agent-storage.js";
import type {
  PersistedWorkspaceDeletionProgress,
  PersistedWorkspaceRecord,
} from "./workspace-registry.js";

export type ArchivedWorkspaceDeleteErrorCode =
  | "workspace_not_found"
  | "not_archived"
  | "archive_changed"
  | "active_agents"
  | "deletion_failed"
  | "partial_failure";

export class ArchivedWorkspaceDeleteError extends Error {
  constructor(
    readonly code: ArchivedWorkspaceDeleteErrorCode,
    message: string,
    options: { activeAgentIds?: string[]; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ArchivedWorkspaceDeleteError";
    if (options.activeAgentIds) {
      this.activeAgentIds = options.activeAgentIds;
    }
  }

  readonly activeAgentIds?: string[];
}

/** The client confirmed an archive that the daemon no longer holds. */
export class ArchivedWorkspaceDeleteConflictError extends ArchivedWorkspaceDeleteError {
  constructor(workspaceId: string) {
    super(
      "archive_changed",
      `Workspace ${workspaceId} is no longer archived at that time; refresh the list`,
    );
    this.name = "ArchivedWorkspaceDeleteConflictError";
  }
}

export interface DeleteArchivedWorkspaceDependencies {
  getWorkspace(workspaceId: string): Promise<PersistedWorkspaceRecord | null>;
  /** Every agent record owned by the workspace, archived or not, hidden or visible. */
  listAgentRecords(workspaceId: string): Promise<StoredAgentRecord[]>;
  /** Guarded delete: fails unless the agent is still archived at the expected snapshot. */
  deleteArchivedAgent(agentId: string, expected: ExpectedArchive): Promise<StoredAgentRecord>;
  notifyAgentRemoved(agent: Pick<StoredAgentRecord, "id" | "workspaceId" | "internal">): void;
  /** Persist or clear durable deletion progress on the workspace record. */
  markDeletionProgress(
    workspaceId: string,
    progress: PersistedWorkspaceDeletionProgress | null,
  ): Promise<void>;
  removeWorkspaceRecord(workspaceId: string): Promise<void>;
  sessionLogger?: Logger;
}

export interface DeleteArchivedWorkspaceRequest {
  workspaceId: string;
  /** The archive stamp the client last saw; deletion proceeds only while it is still current. */
  expectedArchivedAt: string;
}

/**
 * Permanently deletes one archived workspace: all of its agent records first, then the workspace
 * record. Only the exact workspaceId is touched, never a directory lookup: siblings sharing the
 * same checkout, the checkout itself, its worktree and the project record all stay.
 *
 * Every agent is removed through the guarded archived-agent delete, so an agent restored (or
 * re-archived) after the preflight check refuses instead of disappearing. A failure leaves the
 * workspace archived for a retry; agents already removed are gone and never come back.
 */
export async function deleteArchivedWorkspace(
  dependencies: DeleteArchivedWorkspaceDependencies,
  request: DeleteArchivedWorkspaceRequest,
): Promise<{ deletedAgentIds: string[] }> {
  const { workspace, agentRecords } = await loadDeletionSnapshot(dependencies, request.workspaceId);
  if (!workspace) {
    return deleteOrphanedWorkspaceAgents(dependencies, request, agentRecords);
  }
  assertDeletableArchivedWorkspace(workspace, agentRecords, request);
  return deletePersistedWorkspace(dependencies, request, agentRecords);
}

async function loadDeletionSnapshot(
  dependencies: DeleteArchivedWorkspaceDependencies,
  workspaceId: string,
): Promise<{
  workspace: PersistedWorkspaceRecord | null;
  agentRecords: StoredAgentRecord[];
}> {
  let workspace: PersistedWorkspaceRecord | null;
  try {
    workspace = await dependencies.getWorkspace(workspaceId);
  } catch (error) {
    throw new ArchivedWorkspaceDeleteError(
      "deletion_failed",
      errorMessage(error, "Failed to load the archived workspace"),
      { cause: error },
    );
  }

  let agentRecords: StoredAgentRecord[];
  try {
    agentRecords = (await dependencies.listAgentRecords(workspaceId)).filter(
      (record) => record.workspaceId === workspaceId,
    );
  } catch (error) {
    throw new ArchivedWorkspaceDeleteError(
      "deletion_failed",
      errorMessage(error, "Failed to list archived workspace agents"),
      { cause: error },
    );
  }
  return { workspace, agentRecords };
}

// A repeated request after full deletion is a successful no-op. If a workspace record vanished
// while matching archived agents remain, clean those orphans only when every leftover still
// carries the exact archive stamp the caller confirmed.
async function deleteOrphanedWorkspaceAgents(
  dependencies: DeleteArchivedWorkspaceDependencies,
  request: DeleteArchivedWorkspaceRequest,
  agentRecords: readonly StoredAgentRecord[],
): Promise<{ deletedAgentIds: string[] }> {
  if (agentRecords.length === 0) return { deletedAgentIds: [] };
  const activeAgentIds = activeAgentIdsOf(agentRecords);
  if (activeAgentIds.length > 0) {
    throw activeAgentsError(activeAgentIds);
  }
  if (agentRecords.some((record) => record.archivedAt !== request.expectedArchivedAt)) {
    throw new ArchivedWorkspaceDeleteConflictError(request.workspaceId);
  }
  const deletedAgentIds = await deleteAgentRecords(
    dependencies,
    request.workspaceId,
    agentRecords,
    null,
  );
  return { deletedAgentIds };
}

function assertDeletableArchivedWorkspace(
  workspace: PersistedWorkspaceRecord,
  agentRecords: readonly StoredAgentRecord[],
  request: DeleteArchivedWorkspaceRequest,
): void {
  if (!workspace.archivedAt) {
    throw new ArchivedWorkspaceDeleteError(
      "not_archived",
      `Workspace is not archived: ${request.workspaceId}`,
    );
  }
  if (workspace.archivedAt !== request.expectedArchivedAt) {
    throw new ArchivedWorkspaceDeleteConflictError(request.workspaceId);
  }

  // Enumerate the whole membership before touching anything. A workspace that still has an active
  // agent is mid-restore or mid-archive, and deleting it would strand that agent and its directory.
  const activeAgentIds = activeAgentIdsOf(agentRecords);
  if (activeAgentIds.length > 0) {
    throw activeAgentsError(activeAgentIds);
  }
}

type DeletionProgressFactory = (
  phase: PersistedWorkspaceDeletionProgress["phase"],
  remaining?: Iterable<string>,
) => PersistedWorkspaceDeletionProgress;

async function deletePersistedWorkspace(
  dependencies: DeleteArchivedWorkspaceDependencies,
  request: DeleteArchivedWorkspaceRequest,
  agentRecords: readonly StoredAgentRecord[],
): Promise<{ deletedAgentIds: string[] }> {
  const startedAt = new Date().toISOString();
  const remainingAgentIds = new Set(agentRecords.map((record) => record.id));
  const progress: DeletionProgressFactory = (phase, remaining = remainingAgentIds) => ({
    requestedArchivedAt: request.expectedArchivedAt,
    startedAt,
    updatedAt: new Date().toISOString(),
    phase,
    remainingAgentIds: [...remaining],
  });

  try {
    await dependencies.markDeletionProgress(
      request.workspaceId,
      progress(agentRecords.length === 0 ? "removing_record" : "deleting_agents"),
    );
  } catch (error) {
    // Never delete history without the durable recovery marker.
    throw new ArchivedWorkspaceDeleteError(
      "deletion_failed",
      errorMessage(error, "Failed to record workspace deletion progress"),
      { cause: error },
    );
  }

  let deletedAgentIds: string[];
  try {
    deletedAgentIds = await deleteAgentRecords(
      dependencies,
      request.workspaceId,
      agentRecords,
      remainingAgentIds,
    );
  } catch (error) {
    await markDeletionProgressBestEffort(
      dependencies,
      request.workspaceId,
      progress("deleting_agents"),
    );
    throw new ArchivedWorkspaceDeleteError(
      "partial_failure",
      errorMessage(error, "Failed to delete archived workspace agents"),
      { cause: error },
    );
  }

  if (deletedAgentIds.length > 0) {
    dependencies.sessionLogger?.info(
      { workspaceId: request.workspaceId, deletedAgentCount: deletedAgentIds.length },
      "Deleted archived workspace agents",
    );
  }

  await assertNoLeftoverAgents(dependencies, request, progress);
  await markDeletionProgressBestEffort(
    dependencies,
    request.workspaceId,
    progress("removing_record", []),
  );
  await removeWorkspaceRecordAfterAgents(dependencies, request, progress);
  return { deletedAgentIds };
}

// Re-enumerate after the loop. A failed notification never blocks cleanup, but a restored or
// newly created active agent must remain intact and keep the workspace record recoverable.
async function assertNoLeftoverAgents(
  dependencies: DeleteArchivedWorkspaceDependencies,
  request: DeleteArchivedWorkspaceRequest,
  progress: DeletionProgressFactory,
): Promise<void> {
  let leftoverRecords: StoredAgentRecord[];
  try {
    leftoverRecords = (await dependencies.listAgentRecords(request.workspaceId)).filter(
      (record) => record.workspaceId === request.workspaceId,
    );
  } catch (error) {
    await markDeletionProgressBestEffort(
      dependencies,
      request.workspaceId,
      progress("deleting_agents"),
    );
    throw new ArchivedWorkspaceDeleteError(
      "partial_failure",
      errorMessage(error, "Failed to verify archived workspace agents"),
      { cause: error },
    );
  }
  const leftoverActiveAgentIds = activeAgentIdsOf(leftoverRecords);
  if (leftoverActiveAgentIds.length > 0) {
    await markDeletionProgressBestEffort(
      dependencies,
      request.workspaceId,
      progress(
        "deleting_agents",
        leftoverRecords.map((record) => record.id),
      ),
    );
    throw activeAgentsError(leftoverActiveAgentIds);
  }
  if (leftoverRecords.length > 0) {
    await markDeletionProgressBestEffort(
      dependencies,
      request.workspaceId,
      progress(
        "deleting_agents",
        leftoverRecords.map((record) => record.id),
      ),
    );
    throw new ArchivedWorkspaceDeleteError(
      "partial_failure",
      `Workspace still has ${leftoverRecords.length} archived agent record(s); continue cleanup`,
    );
  }
}

// The record goes last: a failure before this leaves an archived workspace the user can retry,
// and never an orphaned workspace whose agents are already gone. Re-check the stamp so a record
// restored behind our back is not removed after its agents were.
async function removeWorkspaceRecordAfterAgents(
  dependencies: DeleteArchivedWorkspaceDependencies,
  request: DeleteArchivedWorkspaceRequest,
  progress: DeletionProgressFactory,
): Promise<void> {
  let latest: PersistedWorkspaceRecord | null;
  try {
    latest = await dependencies.getWorkspace(request.workspaceId);
  } catch (error) {
    throw new ArchivedWorkspaceDeleteError(
      "partial_failure",
      errorMessage(error, "Failed to verify the archived workspace before removal"),
      { cause: error },
    );
  }
  if (!latest?.archivedAt || latest.archivedAt !== request.expectedArchivedAt) {
    throw new ArchivedWorkspaceDeleteConflictError(request.workspaceId);
  }
  try {
    await dependencies.removeWorkspaceRecord(request.workspaceId);
  } catch (error) {
    await markDeletionProgressBestEffort(
      dependencies,
      request.workspaceId,
      progress("removing_record", []),
    );
    throw new ArchivedWorkspaceDeleteError(
      "partial_failure",
      errorMessage(error, "Failed to remove the archived workspace record"),
      { cause: error },
    );
  }
}

function activeAgentIdsOf(records: readonly StoredAgentRecord[]): string[] {
  return records.filter((record) => !record.archivedAt).map((record) => record.id);
}

function activeAgentsError(activeAgentIds: string[]): ArchivedWorkspaceDeleteError {
  return new ArchivedWorkspaceDeleteError(
    "active_agents",
    `Workspace still has ${activeAgentIds.length} active agent(s); archive it again before deleting`,
    { activeAgentIds },
  );
}

async function deleteAgentRecords(
  dependencies: DeleteArchivedWorkspaceDependencies,
  workspaceId: string,
  records: readonly StoredAgentRecord[],
  remainingAgentIds: Set<string> | null,
): Promise<string[]> {
  const deletedAgentIds: string[] = [];
  for (const record of records) {
    if (!record.archivedAt) {
      throw activeAgentsError([record.id]);
    }
    let removed: StoredAgentRecord;
    try {
      removed = await dependencies.deleteArchivedAgent(record.id, {
        workspaceId,
        archivedAt: record.archivedAt,
      });
    } catch (error) {
      throw new ArchivedWorkspaceDeleteError(
        "partial_failure",
        errorMessage(error, `Failed to delete archived agent ${record.id}`),
        { cause: error },
      );
    }
    deletedAgentIds.push(record.id);
    remainingAgentIds?.delete(record.id);
    try {
      dependencies.notifyAgentRemoved(removed);
    } catch (error) {
      dependencies.sessionLogger?.warn(
        { err: error, workspaceId, agentId: record.id },
        "Failed to notify clients about a deleted workspace agent; continuing",
      );
    }
  }
  return deletedAgentIds;
}

async function markDeletionProgressBestEffort(
  dependencies: DeleteArchivedWorkspaceDependencies,
  workspaceId: string,
  progress: PersistedWorkspaceDeletionProgress,
): Promise<void> {
  try {
    await dependencies.markDeletionProgress(workspaceId, progress);
  } catch (error) {
    dependencies.sessionLogger?.warn(
      { err: error, workspaceId },
      "Failed to update archived workspace deletion progress; the existing tombstone remains",
    );
  }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
