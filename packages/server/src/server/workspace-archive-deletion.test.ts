import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

import type { StoredAgentRecord } from "./agent/agent-storage.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import {
  ArchivedWorkspaceDeleteConflictError,
  deleteArchivedWorkspace,
  type DeleteArchivedWorkspaceDependencies,
} from "./workspace-archive-deletion.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceDeletionProgress,
  type PersistedWorkspaceRecord,
} from "./workspace-registry.js";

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
  failRemoveWorkspaceRecord?: boolean;
  progressWrites: Array<{
    workspaceId: string;
    progress: PersistedWorkspaceDeletionProgress | null;
  }>;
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
  const progressWrites: Harness["progressWrites"] = [];

  const harness: Harness = {
    workspaces,
    agents,
    removed,
    notified,
    failDeleteFor,
    progressWrites,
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
      markDeletionProgress: async (workspaceId, progress) => {
        progressWrites.push({ workspaceId, progress });
        const current = workspaces.get(workspaceId);
        if (!current?.archivedAt) return;
        if (progress) {
          workspaces.set(workspaceId, { ...current, archivedDeletion: progress });
          return;
        }
        const { archivedDeletion: _removed, ...withoutProgress } = current;
        workspaces.set(workspaceId, withoutProgress);
      },
      removeWorkspaceRecord: async (workspaceId) => {
        if (harness.failRemoveWorkspaceRecord) {
          throw new Error("workspace registry write failed");
        }
        if (!workspaces.delete(workspaceId)) return;
        removed.push(workspaceId);
      },
    },
  };
  return harness;
}

function createDisk(): { directory: string; marker: string } {
  const directory = createTempDirSync("archived-workspace-delete-");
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
    ).rejects.toMatchObject({
      name: "ArchivedWorkspaceDeleteError",
      code: "not_archived",
    });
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
    ).rejects.toMatchObject({
      name: "ArchivedWorkspaceDeleteError",
      code: "active_agents",
      activeAgentIds: ["agent-restored"],
    });
    expect(harness.agents.size).toBe(2);
    expect(harness.notified).toEqual([]);
    expect(harness.removed).toEqual([]);
    expect(harness.progressWrites).toEqual([]);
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
    expect(harness.workspaces.get("ws")?.archivedDeletion).toMatchObject({
      phase: "deleting_agents",
      remainingAgentIds: ["agent-2"],
    });

    // Retry finishes the delete and only the remaining agent goes.
    harness.failDeleteFor.clear();
    const retry = await deleteArchivedWorkspace(harness.dependencies, {
      workspaceId: "ws",
      expectedArchivedAt: ARCHIVED_AT,
    });
    expect(retry.deletedAgentIds).toEqual(["agent-2"]);
    expect(harness.workspaces.has("ws")).toBe(false);
  });

  test("keeps a removing-record tombstone when the final record write fails, then retries idempotently", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: ARCHIVED_AT })],
      agents: [agentRecord("agent-1", "ws", ARCHIVED_AT)],
    });
    harness.failRemoveWorkspaceRecord = true;

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).rejects.toMatchObject({
      code: "partial_failure",
      message: "workspace registry write failed",
    });

    expect(harness.agents.size).toBe(0);
    expect(harness.removed).toEqual([]);
    expect(harness.workspaces.get("ws")?.archivedDeletion).toMatchObject({
      phase: "removing_record",
      remainingAgentIds: [],
    });

    harness.failRemoveWorkspaceRecord = false;
    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).resolves.toEqual({ deletedAgentIds: [] });
    expect(harness.workspaces.has("ws")).toBe(false);
    expect(harness.removed).toEqual(["ws"]);
  });

  test("treats an already deleted workspace and agents as a successful no-op", async () => {
    const harness = createHarness({ workspaces: [], agents: [] });

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).resolves.toEqual({ deletedAgentIds: [] });
    expect(harness.progressWrites).toEqual([]);
  });

  test("cleans orphaned archived agents with the confirmed stamp after the record is gone", async () => {
    const harness = createHarness({
      workspaces: [],
      agents: [
        agentRecord("agent-orphan", "ws", ARCHIVED_AT),
        agentRecord("agent-other-workspace", "ws-other", ARCHIVED_AT),
      ],
    });

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).resolves.toEqual({ deletedAgentIds: ["agent-orphan"] });
    expect(harness.agents.has("agent-orphan")).toBe(false);
    expect(harness.agents.has("agent-other-workspace")).toBe(true);
  });

  test("refuses orphan cleanup when an agent has a different archive stamp", async () => {
    const harness = createHarness({
      workspaces: [],
      agents: [agentRecord("agent-rearchived", "ws", "2026-12-10T08:00:00.000Z")],
    });

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).rejects.toBeInstanceOf(ArchivedWorkspaceDeleteConflictError);
    expect(harness.agents.size).toBe(1);
  });

  test("keeps the record recoverable if a new archived agent appears after the first pass", async () => {
    const harness = createHarness({
      workspaces: [workspace("ws", { archivedAt: ARCHIVED_AT })],
      agents: [agentRecord("agent-1", "ws", ARCHIVED_AT)],
    });
    const listAgentRecords = harness.dependencies.listAgentRecords;
    let listCalls = 0;
    harness.dependencies.listAgentRecords = async (workspaceId) => {
      listCalls += 1;
      const records = await listAgentRecords(workspaceId);
      if (listCalls === 2) {
        return [...records, agentRecord("agent-late", "ws", ARCHIVED_AT)];
      }
      return records;
    };

    await expect(
      deleteArchivedWorkspace(harness.dependencies, {
        workspaceId: "ws",
        expectedArchivedAt: ARCHIVED_AT,
      }),
    ).rejects.toMatchObject({
      code: "partial_failure",
    });
    expect(harness.workspaces.has("ws")).toBe(true);
    expect(harness.workspaces.get("ws")?.archivedDeletion).toMatchObject({
      phase: "deleting_agents",
      remainingAgentIds: ["agent-late"],
    });
    expect(harness.removed).toEqual([]);
  });
});
