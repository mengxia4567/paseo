import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchivedWorkspacePayload } from "@getpaseo/protocol/messages";
import { queryClient } from "@/data/query-client";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import type { ArchivedWorkspace } from "./hosts";
import { archivedWorkspacesQueryKey, forgetArchivedWorkspace } from "./live-hosts";
import {
  deleteArchivedWorkspace,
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

function harness(input: Partial<DeleteArchivedWorkspaceDeps> = {}) {
  const calls = {
    confirm: [] as ConfirmDialogInput[],
    deleted: [] as [string, string][],
    forgot: [] as [string, string][],
    refreshed: [] as string[],
    purged: [] as [string, string][],
    redirected: [] as [string, string][],
    errors: [] as string[],
  };
  const deps: DeleteArchivedWorkspaceDeps = {
    confirm: async (dialog) => {
      calls.confirm.push(dialog);
      return true;
    },
    supportsDeletion: () => true,
    getClient: () => ({
      deleteArchivedWorkspace: async (workspaceId, expectedArchivedAt) => {
        calls.deleted.push([workspaceId, expectedArchivedAt]);
      },
    }),
    forget: (serverId, workspaceId) => {
      calls.forgot.push([serverId, workspaceId]);
    },
    refresh: (serverId) => {
      calls.refreshed.push(serverId);
    },
    purgeLayout: (serverId, workspaceId) => {
      calls.purged.push([serverId, workspaceId]);
    },
    redirectIfOpen: (serverId, workspaceId) => {
      calls.redirected.push([serverId, workspaceId]);
    },
    toastError: (message) => {
      calls.errors.push(message);
    },
    text: (key, values) => `${key}|${JSON.stringify(values ?? {})}`,
    ...input,
  };
  return { calls, deps };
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
    const { calls, deps } = harness({
      confirm: async (dialog) => {
        calls.confirm.push(dialog);
        return false;
      },
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.confirm[0]).toMatchObject({
      destructive: true,
      title: 'archivedWorkspaces.deleteTitle|{"name":"发布验收"}',
      message: 'archivedWorkspaces.deleteMessage|{"name":"发布验收","count":4}',
      cancelLabel: "common.actions.cancel|{}",
    });
    expect(calls.deleted).toEqual([]);
    expect(calls.forgot).toEqual([]);
    expect(calls.redirected).toEqual([]);
    expect(calls.refreshed).toEqual([]);
  });

  it("confirms deletion without giving a count if the host omitted it", async () => {
    const { calls, deps } = harness();

    await deleteArchivedWorkspace(target({ sessionCount: undefined }), deps);

    expect(calls.confirm[0]?.message).toBe(
      'archivedWorkspaces.deleteMessageWithoutCount|{"name":"发布验收"}',
    );
    expect(calls.deleted).toEqual([["ws", "2026-11-01T10:00:00.000Z"]]);
  });

  it("deletes with the raw stamp, then drops both lists and leaves the open route", async () => {
    const { calls, deps } = harness();

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.deleted).toEqual([["ws", "2026-11-01T10:00:00.000Z"]]);
    expect(calls.forgot).toEqual([["host", "ws"]]);
    expect(calls.purged).toEqual([["host", "ws"]]);
    expect(calls.redirected).toEqual([["host", "ws"]]);
    expect(calls.refreshed).toEqual(["host"]);
    expect(calls.errors).toEqual([]);
  });

  it("toasts and refreshes when the host fails, without hiding the row", async () => {
    const { calls, deps } = harness({
      getClient: () => ({
        deleteArchivedWorkspace: async () => {
          throw new Error("agents already removed");
        },
      }),
    });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.errors).toEqual([
      'archivedWorkspaces.deleteFailed|{"reason":"agents already removed"}',
    ]);
    expect(calls.forgot).toEqual([]);
    expect(calls.redirected).toEqual([]);
    expect(calls.refreshed).toEqual(["host"]);
  });

  it("ignores a second delete while the first confirm is still open", async () => {
    let answer: (confirmed: boolean) => void = () => {};
    const confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const first = harness({ confirm });
    const second = harness({ confirm });

    const pending = deleteArchivedWorkspace(target(), first.deps);
    const ignored = deleteArchivedWorkspace(
      target({ key: "host:other", workspaceId: "other" }),
      second.deps,
    );
    await ignored;

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(second.calls.confirm).toEqual([]);
    answer(false);
    await pending;
  });

  it("does not confirm when the host cannot delete archived workspaces", async () => {
    const { calls, deps } = harness({ supportsDeletion: () => false });

    await deleteArchivedWorkspace(target(), deps);

    expect(calls.confirm).toEqual([]);
    expect(calls.deleted).toEqual([]);
  });
});

function listed(workspaceId: string): ArchivedWorkspacePayload {
  return {
    workspaceId,
    projectId: "p",
    projectName: "Paseo",
    name: workspaceId,
    branch: null,
    archivedAt: "2026-11-01T10:00:00.000Z",
    agents: [],
  };
}

describe("forgetArchivedWorkspace", () => {
  it("removes the workspace from every cached list for that host", () => {
    const sidebar = [...archivedWorkspacesQueryKey("host"), { limit: 8 }];
    const showAll = [...archivedWorkspacesQueryKey("host"), { limit: 200, query: "" }];
    const otherHost = [...archivedWorkspacesQueryKey("other"), { limit: 8 }];
    queryClient.setQueryData(sidebar, {
      serverId: "host",
      hasMore: false,
      workspaces: [listed("gone"), listed("stay")],
    });
    queryClient.setQueryData(showAll, {
      serverId: "host",
      hasMore: true,
      workspaces: [listed("gone")],
    });
    queryClient.setQueryData(otherHost, {
      serverId: "other",
      hasMore: false,
      workspaces: [listed("gone")],
    });

    forgetArchivedWorkspace("host", "gone");

    expect(
      queryClient.getQueryData<{ workspaces: { workspaceId: string }[] }>(sidebar)?.workspaces,
    ).toEqual([expect.objectContaining({ workspaceId: "stay" })]);
    expect(queryClient.getQueryData<{ workspaces: unknown[] }>(showAll)?.workspaces).toEqual([]);
    expect(
      queryClient.getQueryData<{ workspaces: { workspaceId: string }[] }>(otherHost)?.workspaces,
    ).toEqual([expect.objectContaining({ workspaceId: "gone" })]);

    queryClient.removeQueries({ queryKey: archivedWorkspacesQueryKey("host") });
    queryClient.removeQueries({ queryKey: archivedWorkspacesQueryKey("other") });
  });
});
