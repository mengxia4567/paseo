import type { Logger } from "pino";

import type { ExpectedArchive } from "./agent/agent-manager.js";
import type { StoredAgentRecord } from "./agent/agent-storage.js";
import type { PersistedWorkspaceRecord } from "./workspace-registry.js";

/** The client confirmed an archive that the daemon no longer holds. */
export class ArchivedWorkspaceDeleteConflictError extends Error {
  constructor(workspaceId: string) {
    super(`Workspace ${workspaceId} is no longer archived at that time; refresh the list`);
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
  const workspace = await dependencies.getWorkspace(request.workspaceId);
  if (!workspace) {
    throw new Error(`Workspace not found: ${request.workspaceId}`);
  }
  if (!workspace.archivedAt) {
    throw new Error(`Workspace is not archived: ${request.workspaceId}`);
  }
  if (workspace.archivedAt !== request.expectedArchivedAt) {
    throw new ArchivedWorkspaceDeleteConflictError(request.workspaceId);
  }

  // Enumerate the whole membership before touching anything. A workspace that still has an active
  // agent is mid-restore or mid-archive, and deleting it would strand that agent and its directory.
  const agentRecords = (await dependencies.listAgentRecords(request.workspaceId)).filter(
    (record) => record.workspaceId === request.workspaceId,
  );
  const activeAgentIds = agentRecords
    .filter((record) => !record.archivedAt)
    .map((record) => record.id);
  if (activeAgentIds.length > 0) {
    throw new Error(
      `Workspace still has ${activeAgentIds.length} active agent(s); archive it again before deleting`,
    );
  }

  const deletedAgentIds: string[] = [];
  for (const record of agentRecords) {
    const removed = await dependencies.deleteArchivedAgent(record.id, {
      workspaceId: request.workspaceId,
      archivedAt: record.archivedAt!,
    });
    dependencies.notifyAgentRemoved(removed);
    deletedAgentIds.push(record.id);
  }

  if (deletedAgentIds.length > 0) {
    dependencies.sessionLogger?.info(
      { workspaceId: request.workspaceId, deletedAgentCount: deletedAgentIds.length },
      "Deleted archived workspace agents",
    );
  }

  // The record goes last: a failure before this leaves an archived workspace the user can retry,
  // and never an orphaned workspace whose agents are already gone. Re-check the stamp so a record
  // restored behind our back is not removed after its agents were.
  const latest = await dependencies.getWorkspace(request.workspaceId);
  if (!latest?.archivedAt || latest.archivedAt !== request.expectedArchivedAt) {
    throw new ArchivedWorkspaceDeleteConflictError(request.workspaceId);
  }
  await dependencies.removeWorkspaceRecord(request.workspaceId);

  return { deletedAgentIds };
}
