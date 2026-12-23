import { describe, expect, it } from "vitest";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import {
  buildRoomDirectory,
  isRoomEligibleAgent,
  roomDispatchForAgents,
  roomHandleForAgent,
} from "./directory";

function agent(overrides: Partial<Agent> & { internal?: boolean } = {}): Agent {
  return {
    serverId: "host",
    id: "agent_1",
    provider: "codex",
    status: "idle",
    turn: { active: false },
    createdAt: new Date("2026-12-22T06:00:00.000Z"),
    updatedAt: new Date("2026-12-22T06:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-12-22T06:00:00.000Z"),
    capabilities: {},
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Implementer",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    ...overrides,
  } as Agent;
}

const workspace = {
  id: "workspace_1",
  name: "dev",
  title: "Dev",
  background: false,
  archivingAt: null,
  projectDisplayName: "Paseo",
  projectRootPath: "/repo",
} as unknown as WorkspaceDescriptor;

describe("room directory eligibility", () => {
  it("admits only active top-level non-background non-internal agents", () => {
    expect(isRoomEligibleAgent(agent(), workspace)).toBe(true);
    expect(isRoomEligibleAgent(agent({ archivedAt: new Date() }), workspace)).toBe(false);
    expect(isRoomEligibleAgent(agent({ background: true }), workspace)).toBe(false);
    expect(isRoomEligibleAgent(agent({ parentAgentId: "parent" }), workspace)).toBe(false);
    expect(
      isRoomEligibleAgent(agent({ labels: { "paseo.parent-agent-id": "parent" } }), workspace),
    ).toBe(false);
    expect(isRoomEligibleAgent(agent({ internal: true }), workspace)).toBe(false);
    expect(isRoomEligibleAgent(agent(), { ...workspace, background: true })).toBe(false);
  });

  it("builds member options from eligible sessions only", () => {
    const rows = buildRoomDirectory({
      agents: [
        agent({ id: "ok", title: "Okay", workspaceId: workspace.id, cwd: "/repo/worktree" }),
        agent({ id: "child", parentAgentId: "ok" }),
        agent({ id: "archived", archivedAt: new Date() }),
      ],
      workspaces: new Map([[workspace.id, workspace]]),
    });
    expect(rows.map((row) => row.agentId)).toEqual(["ok"]);
    expect(rows[0]).toMatchObject({
      available: true,
      running: false,
      workspaceId: workspace.id,
      cwd: "/repo/worktree",
    });
  });

  it("marks automatic dispatch sessions so pickers can exclude them from invitations", () => {
    const rows = buildRoomDirectory({
      agents: [
        agent({
          id: "dispatch_1",
          title: "dispatch · Feature 1",
          labels: { "paseo.room.dispatch": "room_1" },
        }),
      ],
      workspaces: new Map(),
    });
    expect(rows[0]).toMatchObject({ agentId: "dispatch_1", dispatch: true });
  });

  it("derives the same Unicode handle base as the daemon", () => {
    expect(roomHandleForAgent(agent({ title: "レビュー担当" }))).toBe("レビュー担当");
    expect(roomHandleForAgent(agent({ title: "Développeur · API" }))).toBe("développeur-api");
    expect(roomHandleForAgent(agent({ id: "agent_1", title: "Human" }))).toBe("human-2");
  });

  it("takes dispatcher launch context from the first selected session", () => {
    const rows = buildRoomDirectory({
      agents: [
        agent({ id: "first", title: "First", workspaceId: "ws_1", cwd: "/repo/first" }),
        agent({ id: "second", title: "Second", workspaceId: "ws_2", cwd: "/repo/second" }),
      ],
      workspaces: new Map(),
    });
    expect(roomDispatchForAgents(rows)).toEqual({
      workspaceId: "ws_1",
      cwd: "/repo/first",
    });
    expect(roomDispatchForAgents([])).toEqual({});
  });
});
