import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getFullAccessConfig } from "./daemon-e2e/agent-configs.js";
import { createDaemonTestContext, type DaemonTestContext } from "./test-utils/index.js";
import { DaemonClient } from "./test-utils/daemon-client.js";

// Permanent deletion of an archived workspace, end to end through a real daemon and its client.

let ctx: DaemonTestContext;
const tempRoots: string[] = [];

beforeEach(async () => {
  ctx = await createDaemonTestContext();
});

afterEach(async () => {
  await ctx.cleanup();
  for (const tempRoot of tempRoots.splice(0)) {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

async function createArchivedWorkspace(title: string, agentTitle: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "workspace-archive-delete-"));
  tempRoots.push(directory);
  const created = await ctx.client.createWorkspace({
    source: { kind: "directory", path: directory },
    title,
  });
  if (!created.workspace) throw new Error(created.error ?? "Failed to create workspace");
  const agent = await ctx.client.createAgent({
    ...getFullAccessConfig("codex"),
    cwd: directory,
    workspaceId: created.workspace.id,
    title: agentTitle,
  });
  await ctx.client.sendMessage(agent.id, "Preserve this message until deletion.");
  await ctx.client.waitForFinish(agent.id, 10_000);
  const archived = await ctx.client.archiveWorkspace(created.workspace.id);
  if (!archived.archivedAt) throw new Error(archived.error ?? "Failed to archive workspace");
  return {
    workspaceId: created.workspace.id,
    agentId: agent.id,
    archivedAt: archived.archivedAt,
    persistence: agent.persistence,
    directory,
  };
}

async function listArchived(workspaceId: string) {
  return ctx.client.listArchivedWorkspaces({ limit: 20, workspaceId });
}

test("deletes the archived workspace and its agents, keeping the directory", async () => {
  const workspace = await createArchivedWorkspace("Delete me", "Conversation");

  const listed = await listArchived(workspace.workspaceId);
  expect(listed.workspaces[0]?.archivedAgentCount).toBe(1);
  const manager = ctx.daemon.daemon.agentManager;
  expect(await manager.hasStoredHistory(workspace.agentId)).toBe(true);

  await ctx.client.deleteArchivedWorkspace(workspace.workspaceId, workspace.archivedAt);

  await expect
    .poll(async () => (await listArchived(workspace.workspaceId)).workspaces.length)
    .toBe(0);
  const agents = await ctx.client.fetchAgents({ filter: { includeArchived: true } });
  expect(agents.entries.some((entry) => entry.agent.id === workspace.agentId)).toBe(false);
  expect(existsSync(workspace.directory)).toBe(true);
  expect(await manager.hasStoredHistory(workspace.agentId)).toBe(false);
});

test("notifies a connected client that joined after the workspace was archived", async () => {
  const workspace = await createArchivedWorkspace("Old archive", "Conversation");
  const otherClient = new DaemonClient({ url: `ws://127.0.0.1:${ctx.daemon.port}/ws` });
  await otherClient.connect();
  try {
    const directory = otherClient.observeWorkspaces({ sync: {} });
    const snapshot = await directory.ready;
    expect(snapshot.entries.some((entry) => entry.id === workspace.workspaceId)).toBe(false);
    const removedWorkspaces: string[] = [];
    otherClient.on("workspace_update", (message) => {
      if (message.payload.kind === "remove") removedWorkspaces.push(message.payload.id);
    });

    await ctx.client.deleteArchivedWorkspace(workspace.workspaceId, workspace.archivedAt);

    await expect.poll(() => removedWorkspaces).toContain(workspace.workspaceId);
  } finally {
    await otherClient.close();
  }
});

test("rejects a stale archive stamp and deletes nothing", async () => {
  const workspace = await createArchivedWorkspace("Keep me", "Conversation");

  await expect(
    ctx.client.deleteArchivedWorkspace(workspace.workspaceId, "2026-01-01T00:00:00.000Z"),
  ).rejects.toThrow(/no longer archived/);

  const listed = await listArchived(workspace.workspaceId);
  expect(listed.workspaces).toHaveLength(1);
  const agents = await ctx.client.fetchAgents({ filter: { includeArchived: true } });
  expect(agents.entries.some((entry) => entry.agent.id === workspace.agentId)).toBe(true);
  expect(existsSync(workspace.directory)).toBe(true);
});

test("a provider resume cannot reattach to the workspace when deletion wins", async () => {
  const workspace = await createArchivedWorkspace("Delete during resume", "Conversation");
  if (!workspace.persistence) throw new Error("Expected a persistence handle");
  const storage = ctx.daemon.daemon.agentStorage;
  const listByProviderSession = storage.listByProviderSession.bind(storage);
  const readRecord = Promise.withResolvers<void>();
  const releaseLookup = Promise.withResolvers<void>();
  const lookup = vi
    .spyOn(storage, "listByProviderSession")
    .mockImplementationOnce(async (...args) => {
      const records = await listByProviderSession(...args);
      readRecord.resolve();
      await releaseLookup.promise;
      return records;
    });

  const resume = ctx.client.resumeAgent(workspace.persistence);
  const rejected = expect(resume).rejects.toThrow(/no longer exists/);
  try {
    await readRecord.promise;
    await ctx.client.deleteArchivedWorkspace(workspace.workspaceId, workspace.archivedAt);
  } finally {
    releaseLookup.resolve();
    lookup.mockRestore();
  }
  await rejected;
  expect(await storage.listByWorkspace(workspace.workspaceId)).toEqual([]);
});
