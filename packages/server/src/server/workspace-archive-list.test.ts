import { describe, expect, test } from "vitest";

import type { StoredAgentRecord } from "./agent/agent-storage.js";
import { listArchivedWorkspaces } from "./archive/internal/list.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";

const ARCHIVED_AT = "2026-12-09T08:00:00.000Z";

function agentRecord(
  id: string,
  workspaceId: string,
  extra: { internal?: boolean; background?: boolean; title?: string } = {},
): StoredAgentRecord {
  return {
    id,
    provider: "codex",
    cwd: "/repo",
    workspaceId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    labels: {},
    metadata: {},
    lastStatus: "closed",
    archivedAt: ARCHIVED_AT,
    ...extra,
  } as StoredAgentRecord;
}

describe("listArchivedWorkspaces archivedAgentCount", () => {
  test("counts hidden and subagent records the list leaves out", async () => {
    const workspace = createPersistedWorkspaceRecord({
      workspaceId: "ws-1",
      projectId: "project-1",
      cwd: "/repo",
      kind: "directory",
      displayName: "Archived",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      archivedAt: ARCHIVED_AT,
    });
    const project = createPersistedProjectRecord({
      projectId: "project-1",
      rootPath: "/repo",
      kind: "git",
      displayName: "Repo",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const records = [
      agentRecord("agent-visible", "ws-1", { title: "Visible" }),
      agentRecord("agent-internal", "ws-1", { internal: true }),
      agentRecord("agent-background", "ws-1", { background: true }),
    ];

    const result = await listArchivedWorkspaces({
      dependencies: {
        workspaceRegistry: {
          listArchived: async () => [{ ...workspace, archivedAt: ARCHIVED_AT }],
        },
        listProjects: async () => [project],
        agentStorage: {
          listByWorkspaces: async () => records,
        },
      },
      request: { limit: 10 },
    });

    expect(result.workspaces).toHaveLength(1);
    expect(result.workspaces[0].agents.map((agent) => agent.id)).toEqual(["agent-visible"]);
    expect(result.workspaces[0].archivedAgentCount).toBe(3);
  });
});
