import { isAgentTurnRunning } from "@getpaseo/protocol/agent-state-bucket";
import { isDelegatedAgent } from "@getpaseo/protocol/agent-labels";
import type { Agent } from "@/stores/session-store";
import type { WorkspaceDescriptor } from "@/stores/session-store";

export interface RoomDirectoryAgent {
  agentId: string;
  handle: string;
  title: string;
  provider: string;
  project: string;
  workspace: string;
  workspaceId?: string;
  cwd?: string;
  running: boolean;
  available: boolean;
  /** An automatic @dispatch session; keep it out of room-invite pickers. */
  dispatch?: boolean;
}

const RESERVED_ROOM_HANDLES = new Set(["human", "all", "system"]);
const ROOM_DISPATCH_LABEL = "paseo.room.dispatch";

function sanitizeRoomHandleSource(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

export function isRoomEligibleAgent(
  agent: Agent & { internal?: boolean },
  workspace?: WorkspaceDescriptor,
): boolean {
  return (
    !agent.archivedAt &&
    !agent.background &&
    !agent.internal &&
    !agent.parentAgentId &&
    !isDelegatedAgent(agent) &&
    workspace?.background !== true &&
    !workspace?.archivingAt
  );
}

export function roomHandleForAgent(agent: Pick<Agent, "id" | "title" | "labels">): string {
  const fromTitle = sanitizeRoomHandleSource(agent.title ?? "");
  const fromId = sanitizeRoomHandleSource(agent.id);
  const base = fromTitle || fromId || "agent";
  return RESERVED_ROOM_HANDLES.has(base) ? `${base}-2` : base;
}

export function buildRoomDirectory(input: {
  agents: Iterable<Agent>;
  workspaces: Map<string, WorkspaceDescriptor>;
}): RoomDirectoryAgent[] {
  const rows: RoomDirectoryAgent[] = [];
  for (const agent of input.agents) {
    const workspace = agent.workspaceId ? input.workspaces.get(agent.workspaceId) : undefined;
    if (!isRoomEligibleAgent(agent, workspace)) continue;
    rows.push({
      agentId: agent.id,
      handle: roomHandleForAgent(agent),
      title: agent.title?.trim() || agent.id,
      provider: agent.provider,
      project: workspace?.projectDisplayName ?? workspace?.project?.projectName ?? agent.cwd,
      workspace: workspace?.title?.trim() || workspace?.name || agent.cwd,
      workspaceId: agent.workspaceId,
      cwd: agent.cwd,
      running: isAgentTurnRunning(agent),
      available: true,
      ...(agent.labels?.[ROOM_DISPATCH_LABEL] !== undefined ? { dispatch: true } : {}),
    });
  }
  rows.sort((left, right) => left.title.localeCompare(right.title));
  return rows;
}

export function groupDirectoryByProject(
  agents: readonly RoomDirectoryAgent[],
): Array<{ project: string; workspace: string; agents: RoomDirectoryAgent[] }> {
  const groups = new Map<
    string,
    { project: string; workspace: string; agents: RoomDirectoryAgent[] }
  >();
  for (const agent of agents) {
    const key = `${agent.project}\u0000${agent.workspace}`;
    const group = groups.get(key) ?? {
      project: agent.project,
      workspace: agent.workspace,
      agents: [],
    };
    group.agents.push(agent);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function directoryAgentById(
  agents: readonly RoomDirectoryAgent[],
  agentId: string,
): RoomDirectoryAgent | undefined {
  return agents.find((agent) => agent.agentId === agentId);
}

/** Launch context for the auto-created dispatcher, taken from the first selected session. */
export function roomDispatchForAgents(agents: readonly RoomDirectoryAgent[]): {
  workspaceId?: string;
  cwd?: string;
} {
  const first = agents[0];
  return {
    ...(first?.workspaceId ? { workspaceId: first.workspaceId } : {}),
    ...(first?.cwd ? { cwd: first.cwd } : {}),
  };
}
