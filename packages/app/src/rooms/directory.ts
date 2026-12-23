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
  running: boolean;
  available: boolean;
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
  const labeled = agent.labels["paseo.handle"] ?? agent.labels.handle;
  if (labeled?.trim()) return labeled.trim();
  const title = agent.title?.trim();
  if (title) {
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug) return slug;
  }
  return agent.id;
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
      running: isAgentTurnRunning(agent),
      available: true,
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
