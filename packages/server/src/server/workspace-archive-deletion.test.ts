import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import type { StoredAgentRecord } from "./agent/agent-storage.js";
import {
  ArchivedWorkspaceDeleteConflictError,
  deleteArchivedWorkspace,
  type DeleteArchivedWorkspaceDependencies,
} from "./workspace-archive-deletion.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "./workspace-registry.js";

const cleanupPaths: string[] = [];

afterEach(() => {
  for (const target of cleanupPaths.splice(0)) {
    rmSync(target, { recursive: true, force: true });
  }
});

const ARCHIVED_AT = "2026-12-09T08:00:00.000Z";

function workspace(
  workspaceId: string,
  overrides: Partial<Parameters<typeof createPersistedWorkspaceRecord>[0]> = {},
): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId: "project-1",
    cwd: "/repo",
    kind: "directory",
    displayName: workspaceId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  });
}

function agentRecord(
  id: string,
  workspaceId: string,
  archivedAt: string | null,
  extra: { internal?: boolean; background?: boolean } = {},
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
    archivedAt,
    ...extra,
  } as StoredAgentRecord;
}

interface Harness {
  dependencies: DeleteArchivedWorkspaceDependencies;
  workspaces: Map<string, PersistedWorkspaceRecord>;
  agents: Map<string, StoredAgentRecord>;
  removed: string[];
  notified: string[];
  failDeleteFor?: Set<string>;
}

function createHarness(input: {
  workspaces: PersistedWorkspaceRecord[];
  agents: StoredAgentRecord[];
}): Harness {
  const workspaces = new Map(input.workspaces.map((record) => [record.workspaceId, record]));
  const agents = new Map(input.agents.map((record) => [record.id, record]));
  const removed: string[] = [];
  const notified: string[] = [];
  const failDeleteFor = new Set<string>();

  const harness: Harness = {
    workspaces,
    agents,
    removed,
    notified,
    failDeleteFor,
    dependencies: {
      getWorkspace: async (workspaceId) => workspaces.get(workspaceId) ?? null,
      listAgentRecords: async (workspaceId) =>
        [...agents.values()].filter((record) => record.workspaceId === workspaceId),
      deleteArchivedAgent: async (agentId, expected) => {
        if (failDeleteFor.has(agentId)) {
          throw new Error(`delete failed for ${agentId}`);
        }
        const record = agents.get(agentId);
        if (
          !record ||
          !record.archivedAt ||
          record.archivedAt !== expected.archivedAt ||
          record.workspaceId !== expected.workspaceId
        ) {
          throw new Error(`agent ${agentId} is no longer archived in this workspace`);
        }
        agents.delete(agentId);
        return record;
      },
      notifyAgentRemoved: (agent) => {
        notified.push(agent.id);
      },
      removeWorkspaceRecord: async (workspaceId) => {
        if (!workspaces.delete(workspaceId)) return;
        removed.push(workspaceId);
      },
    },
  };
  return harness;
}

function createDisk(): { directory: string; marker: string } {
  const directory = mkdtempSync(path.join(tmpdir(), "archived-workspace-delete-"));
  cleanupPaths.push(directory);
  const marker = path.join(directory, "keep.txt");
  writeFileSync(marker, "untouched\n");
  return { directory, marker };
}

describe("deleteArchivedWorkspace", () => {
  test("removes every member including hidden ones, then the record, leaving disk and siblings alone", async () => {
    const disk = createDisk();
    const gone = workspace("ws-gone", {
      cwd: disk.directory,
      archivedAt: ARCHIVED_AT,
    });
    const sibling = workspace("ws-sibling", {
      cwd: disk.directory,
      displayName: "sibling",
    });
    const harness = createHarness({
      workspaces: [gone, sibling],
      agents: [
        agentRecord("agent-visible", "ws-gone", ARCHIVED_AT),
        agentRecord("agent-hidden", "ws-gone", ARCHIVED_AT, { internal: true }),
        agentRecord("agent-background", "ws-gone", ARCHIVED_AT, { background: true }),
        agentRecord("agent-sibling", "ws-sibling", null),
      ],
    });

    const result = await deleteArchivedWorkspace(harness.dependencies, {
      workspaceId: "ws-gone",
      expectedArchivedAt: ARCHIVED_AT,
    });

    expect(result.deletedAgentIds.sort()).toEqual([
      "agent-background",
      "agent-hidden",
      "agent-visible",
    ]);
    expect(harness.notified.sort()).toEqual(["agent-background", "agent-hidden", "agent-visible"]);
    expect(harness.removed).toEqual(["ws-gone"]);
    // The sibling workspace and the shared checkout are untouched.
    expect(harness.workspaces.has("ws-sibling")).toBe(true);
    expect(harness.agents.has("agent-sibling")).toBe(true);
    expect(existsSync(disk.marker)).toBe(true);
    expect(readFileSync(disk.marker, "utf8")).toBe("untouched\n");
  });

  test("removes the workspace record last", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: ARCHIVED_AT })],
      agents: [agentRecord("agent-1", "ws", ARCHIVED_AT)],
    });
    const order: string[] = [];
    const dependencies: DeleteArchivedWorkspaceDependencies = {
      ...harness.dependencies,
      deleteArchivedAgent: async (agentId, expected) => {
        order.push(`agent:${agentId}`);
        return harness.dependencies.deleteArchivedAgent(agentId, expected);
      },
      removeWorkspaceRecord: async (workspaceId) => {
        order.push("workspace");
        await harness.dependencies.removeWorkspaceRecord(workspaceId);
      },
    };

    await deleteArchivedWorkspace(dependencies, {
      workspaceId: "ws",
      expectedArchivedAt: ARCHIVED_AT,
    });
    expect(order).toEqual(["agent:agent-1", "workspace"]);
  });

  test("rejects a stale confirmation and deletes nothing", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: ARCHIVED_AT })],
      agents: [agentRecord("agent-1", "ws", ARCHIVED_AT)],
    });

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: "2026-12-08T08:00:00.000Z",
      }),
    ).rejects.toBeInstanceOf(ArchivedWorkspaceDeleteConflictError);
    expect(harness.agents.size).toBe(1);
    expect(harness.removed).toEqual([]);
    expect(harness.notified).toEqual([]);
  });

  test("rejects a workspace that is no longer archived", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: null })],
      agents: [agentRecord("agent-1", "ws", null)],
    });

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).rejects.toThrow("not archived");
    expect(harness.agents.size).toBe(1);
  });

  test("rejects before deleting anything when a member is still active", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: ARCHIVED_AT })],
      agents: [
        agentRecord("agent-archived", "ws", ARCHIVED_AT),
        agentRecord("agent-restored", "ws", null),
      ],
    });

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).rejects.toThrow("active agent");
    expect(harness.agents.size).toBe(2);
    expect(harness.notified).toEqual([]);
    expect(harness.removed).toEqual([]);
  });

  test("a mid-way failure keeps the workspace archived and never resurrects deleted agents", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: ARCHIVED_AT })],
      agents: [
        agentRecord("agent-1", "ws", ARCHIVED_AT),
        agentRecord("agent-2", "ws", ARCHIVED_AT),
      ],
    });
    harness.failDeleteFor.add("agent-2");

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).rejects.toThrow("delete failed for agent-2");

    expect(harness.workspaces.has("ws")).toBe(true);
    expect(harness.removed).toEqual([]);
    expect(harness.agents.has("agent-1")).toBe(false);
    expect(harness.agents.has("agent-2")).toBe(true);

    // Retry finishes the delete and only the remaining agent goes.
    harness.failDeleteFor.clear();
    const retry = await deleteArchivedWorkspace(harness.dependencies, {
      workspaceId: "ws",
      expectedArchivedAt: ARCHIVED_AT,
    });
    expect(retry.deletedAgentIds).toEqual(["agent-2"]);
    expect(harness.workspaces.has("ws")).toBe(false);
  });
});
