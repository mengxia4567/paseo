import type { ArchivedWorkspacePayload } from "../../messages.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import {
  resolveProjectDisplayName,
  resolveWorkspaceDisplayName,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";

export type ArchivedRecord = PersistedWorkspaceRecord & { archivedAt: string };

/** Where a page of archived workspaces starts: rows archived before this one. */
export interface ArchiveCursor {
  archivedAt: string;
  workspaceId: string;
}

function isArchived(workspace: PersistedWorkspaceRecord): workspace is ArchivedRecord {
  return workspace.archivedAt !== null;
}

export function latestArchiveFirst(left: ArchiveCursor, right: ArchiveCursor): number {
  return (
    right.archivedAt.localeCompare(left.archivedAt) ||
    left.workspaceId.localeCompare(right.workspaceId)
  );
}

export function projectNamesOf(projects: readonly PersistedProjectRecord[]): Map<string, string> {
  return new Map(
    projects.map((project) => [project.projectId, resolveProjectDisplayName(project)]),
  );
}

/**
 * Archived workspaces the host can still restore, latest archive first. A workspace whose
 * project was removed is left out. A projectless workspace has no project to lose, and a client
 * that cannot show one never counts it toward a page (`includeProjectless: false`).
 */
export function archivedCandidates(
  workspaces: readonly PersistedWorkspaceRecord[],
  projectNames: ReadonlyMap<string, string>,
  options: { includeProjectless: boolean } = { includeProjectless: true },
): ArchivedRecord[] {
  return workspaces
    .filter(isArchived)
    .filter((workspace) =>
      workspace.projectId === null
        ? options.includeProjectless
        : projectNames.has(workspace.projectId),
    )
    .sort(latestArchiveFirst);
}

export function projectNameOf(
  workspace: PersistedWorkspaceRecord,
  projectNames: ReadonlyMap<string, string>,
): string | null {
  return workspace.projectId === null ? null : (projectNames.get(workspace.projectId) ?? null);
}

/**
 * When the user last used the chat. Not its activity time: archiving rewrites that, so it would
 * order agents by which one happened to be archived last.
 */
function lastUsedAt(agent: StoredAgentRecord): string {
  return agent.lastUserMessageAt ?? agent.createdAt;
}

export interface WorkspaceAgents {
  /** The agents the list shows, last used first. */
  agents: StoredAgentRecord[];
  /** Every record the workspace owns, including the hidden and subagent ones the list omits. */
  total: number;
}

/**
 * The agents each workspace lists, last used first, read in one storage call. Every agent of a
 * background workspace is background; elsewhere those stay hidden. `total` keeps the hidden
 * records so a delete confirmation can say how many conversations go with the workspace.
 */
export async function agentsOfWorkspaces(
  agentStorage: Pick<AgentStorage, "listByWorkspaces">,
  workspaces: readonly PersistedWorkspaceRecord[],
): Promise<Map<string, WorkspaceAgents>> {
  const byId = new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace]));
  const byWorkspace = new Map<string, WorkspaceAgents>(
    workspaces.map((workspace) => [workspace.workspaceId, { agents: [], total: 0 }]),
  );
  const records = await agentStorage.listByWorkspaces(byId.keys(), { includeArchived: true });
  for (const record of records) {
    const workspace = record.workspaceId ? byId.get(record.workspaceId) : undefined;
    if (!workspace) continue;
    const entry = byWorkspace.get(workspace.workspaceId)!;
    entry.total += 1;
    if (record.internal || (record.background && !workspace.background)) continue;
    entry.agents.push(record);
  }
  for (const entry of byWorkspace.values()) {
    entry.agents.sort((left, right) => lastUsedAt(right).localeCompare(lastUsedAt(left)));
  }
  return byWorkspace;
}

export function toArchivedWorkspacePayload(input: {
  workspace: ArchivedRecord;
  projectName: string | null;
  agents: readonly StoredAgentRecord[];
  archivedAgentCount: number;
}): ArchivedWorkspacePayload {
  return {
    workspaceId: input.workspace.workspaceId,
    projectId: input.workspace.projectId,
    projectName: input.projectName,
    name: resolveWorkspaceDisplayName(input.workspace),
    branch: input.workspace.branch,
    archivedAt: input.workspace.archivedAt,
    archivedAgentCount: input.archivedAgentCount,
    agents: input.agents.map((agent) => ({
      id: agent.id,
      title: agent.title ?? null,
      provider: agent.provider,
    })),
  };
}
