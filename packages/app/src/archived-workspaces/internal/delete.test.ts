import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import type { ArchivedWorkspaceDeleteNotice } from "./delete-notice";
import type { ArchivedWorkspace } from "./hosts";
import {
  deleteArchivedWorkspace,
  isArchivedWorkspaceDeletionPending,
  resetArchivedWorkspaceDeletionForTests,
  toArchivedWorkspaceDeleteTarget,
  type ArchivedWorkspaceDeleteTarget,
  type DeleteArchivedWorkspaceDeps,
} from "./delete";

function workspace(input: Partial<ArchivedWorkspace> = {}): ArchivedWorkspace {
  return {
    key: "host:ws",
    serverId: "host",
    workspaceId: "ws",
    name: "发布验收",
    projectName: "Paseo",
    projectKey: "paseo",
    branch: null,
    archivedAt: new Date("2026-11-01T10:00:00.000Z"),
    agents: [
      { id: "visible", title: "One", provider: "claude" },
      { id: "other", title: null, provider: "codex" },
    ],
    ...input,
  };
}

function target(input: Partial<ArchivedWorkspaceDeleteTarget> = {}): ArchivedWorkspaceDeleteTarget {
  return {
    key: "host:ws",
    serverId: "host",
    workspaceId: "ws",
    name: "发布验收",
    archiveTimestamp: "2026-11-01T10:00:00.000Z",
    sessionCount: 4,
    ...input,
  };
}

interface Calls {
  confirm: ConfirmDialogInput[];
  deleted: [string, string][];
  listed: string[];
  fetched: string[];
  archivedAgents: string[];
  reported: string[];
  purged: [string, string][];
  redirected: [string, string][];
  notices: ArchivedWorkspaceDeleteNotice[];
  opened: [string, string, string][];
}

interface HarnessInput {
  client?: {
    deleteArchivedWorkspace?: (workspaceId: string, expectedArchivedAt: string) => Promise<void>;
    listArchivedWorkspaces?: (options: {
      limit: number;
      workspaceId?: string;
      includeBackground?: boolean;
    }) => Promise<{
      workspaces: Array<{ workspaceId: string }>;
      hasMore: boolean;
    }>;
    fetchWorkspace?: (workspaceId: string) => Promise<unknown>;
    archiveAgent?: (agentId: string) => Promise<{ archivedAt: string }>;
  };
  confirmResult?: boolean | (() => Promise<boolean>);
  supportsDeletion?: boolean;
  purgeLayout?: (serverId: string, workspaceId: string) => void | Promise<void>;
  redirectIfOpen?: (serverId: string, workspaceId: string) => void;
}

function harness(input: HarnessInput = {}) {
  const calls: Calls = {
    confirm: [],
    deleted: [],
    listed: [],
    fetched: [],
    archivedAgents: [],
    reported: [],
    purged: [],
    redirected: [],
    notices: [],
    opened: [],
  };
  const client = {
    deleteArchivedWorkspace: async (workspaceId: string, expectedArchivedAt: string) => {
      calls.deleted.push([workspaceId, expectedArchivedAt]);
      await input.client?.deleteArchivedWorkspace?.(workspaceId, expectedArchivedAt);
    },
    listArchivedWorkspaces: async (options: {
      limit: number;
      workspaceId?: string;
      includeBackground?: boolean;
    }) => {
      calls.listed.push(options.workspaceId ?? "");
      return (
        input.client?.listArchivedWorkspaces?.(options) ?? {
          workspaces: [],
          hasMore: false,
        }
      );
    },
    fetchWorkspace: async (workspaceId: string) => {
      calls.fetched.push(workspaceId);
      return input.client?.fetchWorkspace?.(workspaceId) ?? null;
    },
    archiveAgent: async (agentId: string) => {
      calls.archivedAgents.push(agentId);
      return input.client?.archiveAgent?.(agentId) ?? { archivedAt: "2026-11-01T10:00:00.000Z" };
    },
  };
  const deps: DeleteArchivedWorkspaceDeps = {
    confirm: async (dialog) => {
      calls.confirm.push(dialog);
      if (typeof input.confirmResult === "function") return input.confirmResult();
      return input.confirmResult ?? true;
    },
    supportsDeletion: () => input.supportsDeletion ?? true,
    getClient: () => client,
    reportDeleted: (key) => {
      calls.reported.push(key);
    },
    purgeLayout: async (serverId, workspaceId) => {
      calls.purged.push([serverId, workspaceId]);
      await input.purgeLayout?.(serverId, workspaceId);
    },
    redirectIfOpen: (serverId, workspaceId) => {
      calls.redirected.push([serverId, workspaceId]);
      input.redirectIfOpen?.(serverId, workspaceId);
    },
    showNotice: (notice) => {
      calls.notices.push(notice);
    },
    openAgent: (serverId, workspaceId, agentId) => {
      calls.opened.push([serverId, workspaceId, agentId]);
    },
    text: (key, values) => `${key}|${JSON.stringify(values ?? {})}`,
  };
  return { calls, deps, client };
}

function timeoutError(): Error {
  return Object.assign(new Error("No response to workspace.archive.delete.request after 30000ms"), {
    code: "DAEMON_REQUEST_TIMEOUT",
  });
}

function activeAgentsError(agentIds: string[]): Error {
  return Object.assign(new Error("Workspace still has active agents"), {
    code: "active_agents",
    activeAgentIds: agentIds,
  });
}

function partialFailureError(): Error {
  return Object.assign(new Error("Workspace deletion did not finish; continue cleanup"), {
    code: "partial_failure",
  });
}

async function flushAsyncWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("toArchivedWorkspaceDeleteTarget", () => {
  it("uses the host's session count and the raw archive stamp", () => {
    expect(
      toArchivedWorkspaceDeleteTarget(
        workspace({ archiveTimestamp: "2026-11-01T10:00:00.000Z", archivedAgentCount: 4 }),
      ),
    ).toMatchObject({ archiveTimestamp: "2026-11-01T10:00:00.000Z", sessionCount: 4 });
  });

  it("keeps the target without turning the preview into a count", () => {
    expect(
      toArchivedWorkspaceDeleteTarget(workspace({ archiveTimestamp: "2026-11-01T10:00:00.000Z" })),
    ).toMatchObject({ sessionCount: undefined });
  });

  it("skips a history row that has no archive stamp to send back", () => {
    expect(toArchivedWorkspaceDeleteTarget(workspace({ archivedAgentCount: 4 }))).toBeNull();
  });
});

describe("deleteArchivedWorkspace", () => {
  beforeEach(() => {
    resetArchivedWorkspaceDeletionForTests();
  });

  it("asks with a destructive confirm and stops when cancelled", async () => {
    const { calls, deps } = harness({ confirmResult: false });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.confirm[0]).toMatchObject({
      destructive: true,
      title: 'archivedWorkspaces.deleteTitle|{"name":"发布验收"}',
      message: 'archivedWorkspaces.deleteMessage|{"name":"发布验收","count":4}',
      cancelLabel: "common.actions.cancel|{}",
    });
    expect(calls.deleted).toEqual([]);
    expect(calls.redirected).toEqual([]);
  });

  it("confirms deletion without giving a count if the host omitted it", async () => {
    const { calls, deps } = harness();

    await deleteArchivedWorkspace(target({ sessionCount: undefined }), deps);

    expect(calls.confirm[0]?.message).toBe(
      'archivedWorkspaces.deleteMessageWithoutCount|{"name":"发布验收"}',
    );
    expect(calls.deleted).toEqual([["ws", "2026-11-01T10:00:00.000Z"]]);
  });

  it("reports the server success before best-effort local cleanup", async () => {
    const order: string[] = [];
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          order.push("delete");
        },
      },
      purgeLayout: async () => {
        order.push("purge");
      },
      redirectIfOpen: () => {
        order.push("redirect");
      },
    });
    const reportDeleted = deps.reportDeleted;
    deps.reportDeleted = (key) => {
      order.push("report");
      reportDeleted(key);
    };

    await deleteArchivedWorkspace(target(), deps);

    expect(order).toEqual(["delete", "report", "purge", "redirect"]);
    expect(calls.reported).toEqual(["workspace:host:ws"]);
    expect(calls.purged).toEqual([["host", "ws"]]);
    expect(calls.redirected).toEqual([["host", "ws"]]);
    expect(calls.notices).toEqual([]);
  });

  it("keeps the deletion successful when local cleanup fails and reports it separately", async () => {
    const { calls, deps } = harness({
      purgeLayout: () => {
        throw new Error("layout storage unavailable");
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.reported).toEqual(["workspace:host:ws"]);
    expect(calls.redirected).toEqual([["host", "ws"]]);
    expect(calls.notices).toEqual([
      expect.objectContaining({
        variant: "warning",
        message: 'archivedWorkspaces.cleanupFailed|{"reason":"layout storage unavailable"}',
      }),
    ]);
    expect(calls.notices.some((notice) => notice.message.includes("deleteFailed"))).toBe(false);
  });

  it("allows different workspaces to delete in parallel and keeps the same workspace single-flight", async () => {
    const gates = new Map<string, () => void>();
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: (workspaceId) =>
          new Promise<void>((resolve) => {
            gates.set(workspaceId, resolve);
          }),
      },
    });

    const first = deleteArchivedWorkspace(target(), deps);
    const duplicate = deleteArchivedWorkspace(target(), deps);
    const other = deleteArchivedWorkspace(
      target({ key: "host:other", workspaceId: "other" }),
      deps,
    );

    await vi.waitFor(() => expect(gates.size).toBe(2));
    expect(calls.deleted).toEqual([
      ["ws", "2026-11-01T10:00:00.000Z"],
      ["other", "2026-11-01T10:00:00.000Z"],
    ]);

    gates.get("ws")?.();
    gates.get("other")?.();
    await Promise.all([first, duplicate, other]);
    expect(calls.deleted).toHaveLength(2);
    expect(calls.reported.sort()).toEqual(["workspace:host:other", "workspace:host:ws"]);
  });

  it("offers re-archive and open-session actions for active agents, then retries", async () => {
    let attempts = 0;
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          attempts += 1;
          if (attempts === 1) throw activeAgentsError(["agent-a", "agent-b"]);
        },
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.notices).toHaveLength(1);
    expect(calls.notices[0]).toMatchObject({
      variant: "error",
      message: 'archivedWorkspaces.deleteErrors.activeAgents|{"count":2}',
      actions: [
        expect.objectContaining({
          label: "archivedWorkspaces.deleteErrors.rearchiveAndRetry|{}",
        }),
        expect.objectContaining({
          label: "archivedWorkspaces.deleteErrors.openActiveSession|{}",
        }),
      ],
    });
    expect(calls.reported).toEqual([]);

    calls.notices[0]!.actions?.[1]!.onPress();
    expect(calls.opened).toEqual([["host", "ws", "agent-a"]]);

    calls.notices[0]!.actions?.[0]!.onPress();
    await flushAsyncWork();
    expect(calls.archivedAgents).toEqual(["agent-a", "agent-b"]);
    expect(calls.deleted).toHaveLength(2);
    expect(calls.reported).toEqual(["workspace:host:ws"]);
    expect(calls.confirm).toHaveLength(1);
  });

  it("offers continue cleanup after a partial failure and retries without another confirm", async () => {
    let attempts = 0;
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          attempts += 1;
          if (attempts === 1) throw partialFailureError();
        },
      },
    });

    await deleteArchivedWorkspace(target(), deps);
    expect(calls.notices[0]).toMatchObject({
      variant: "error",
      message: "archivedWorkspaces.deleteErrors.partialFailure|{}",
      actions: [
        expect.objectContaining({
          label: "archivedWorkspaces.deleteErrors.continueCleanup|{}",
        }),
      ],
    });

    calls.notices[0]!.actions?.[0]!.onPress();
    await flushAsyncWork();
    expect(calls.deleted).toHaveLength(2);
    expect(calls.confirm).toHaveLength(1);
    expect(calls.reported).toEqual(["workspace:host:ws"]);
  });

  it("reconciles a timed-out delete by pulling the archive list before deciding", async () => {
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          throw timeoutError();
        },
        listArchivedWorkspaces: async () => ({
          workspaces: [{ workspaceId: "ws" }],
          hasMore: false,
        }),
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.listed).toEqual(["ws"]);
    expect(calls.reported).toEqual([]);
    expect(calls.purged).toEqual([]);
    expect(calls.notices).toEqual([
      expect.objectContaining({
        variant: "error",
        message: "archivedWorkspaces.deleteErrors.timeout|{}",
      }),
    ]);
  });

  it("treats a timed-out delete as successful only when both archive and active lists agree", async () => {
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          throw timeoutError();
        },
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.listed).toEqual(["ws"]);
    expect(calls.fetched).toEqual(["ws"]);
    expect(calls.reported).toEqual(["workspace:host:ws"]);
    expect(calls.purged).toEqual([["host", "ws"]]);
    expect(calls.notices).toEqual([]);
  });

  it("keeps the row when a disconnected request cannot be reconciled", async () => {
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          throw Object.assign(new Error("Transport not connected"), {
            code: "DAEMON_CONNECTION_LOST",
          });
        },
        listArchivedWorkspaces: async () => {
          throw new Error("still offline");
        },
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.reported).toEqual([]);
    expect(calls.purged).toEqual([]);
    expect(calls.notices).toEqual([
      expect.objectContaining({
        message: "archivedWorkspaces.deleteErrors.disconnected|{}",
      }),
    ]);
  });

  it("keeps the row when a re-archived active workspace is found during reconciliation", async () => {
    const { calls, deps } = harness({
      client: {
        deleteArchivedWorkspace: async () => {
          throw timeoutError();
        },
        fetchWorkspace: async () => ({ id: "ws" }),
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.reported).toEqual([]);
    expect(calls.purged).toEqual([]);
    expect(calls.notices[0]?.message).toBe("archivedWorkspaces.deleteErrors.timeout|{}");
  });

  it("does not confirm when the host cannot delete archived workspaces", async () => {
    const { calls, deps } = harness({ supportsDeletion: false });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.confirm).toEqual([]);
    expect(calls.deleted).toEqual([]);
  });
});

describe("isArchivedWorkspaceDeletionPending", () => {
  it("scopes pending state to the serverId:workspaceId target", () => {
    const active = new Set(["host:ws"]);
    expect(isArchivedWorkspaceDeletionPending(active, target({ key: "renamed-key" }))).toBe(true);
    expect(
      isArchivedWorkspaceDeletionPending(
        active,
        target({ key: "host:other", workspaceId: "other" }),
      ),
    ).toBe(false);
    expect(isArchivedWorkspaceDeletionPending(active)).toBe(true);
    expect(isArchivedWorkspaceDeletionPending(new Set())).toBe(false);
  });
});
