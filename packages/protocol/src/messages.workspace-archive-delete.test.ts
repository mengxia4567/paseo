import { describe, expect, test } from "vitest";

import {
  ArchivedWorkspacePayloadSchema,
  ServerInfoStatusPayloadSchema,
  WorkspaceArchiveDeleteRequestSchema,
  WorkspaceArchiveDeleteResponseSchema,
} from "./messages.js";

describe("workspace.archive.delete", () => {
  test("parses the workspace and the archive stamp the client confirmed", () => {
    expect(
      WorkspaceArchiveDeleteRequestSchema.parse({
        type: "workspace.archive.delete.request",
        workspaceId: "workspace-1",
        archivedAt: "2026-12-09T08:00:00.000Z",
        requestId: "req-1",
      }),
    ).toEqual({
      type: "workspace.archive.delete.request",
      workspaceId: "workspace-1",
      archivedAt: "2026-12-09T08:00:00.000Z",
      requestId: "req-1",
    });
  });

  test("requires the expected archive stamp", () => {
    expect(
      WorkspaceArchiveDeleteRequestSchema.safeParse({
        type: "workspace.archive.delete.request",
        workspaceId: "workspace-1",
        requestId: "req-1",
      }).success,
    ).toBe(false);
  });

  test("parses a rejected response", () => {
    expect(
      WorkspaceArchiveDeleteResponseSchema.parse({
        type: "workspace.archive.delete.response",
        payload: {
          requestId: "req-1",
          workspaceId: "workspace-1",
          accepted: false,
          error: "Workspace is not archived: workspace-1",
        },
      }).payload.accepted,
    ).toBe(false);
  });

  test("keeps errorCode and activeAgentIds optional for older hosts", () => {
    const legacy = WorkspaceArchiveDeleteResponseSchema.parse({
      type: "workspace.archive.delete.response",
      payload: {
        requestId: "req-1",
        workspaceId: "workspace-1",
        accepted: false,
        error: "Workspace still has active agents",
      },
    });
    expect(legacy.payload.errorCode).toBeUndefined();
    expect(legacy.payload.activeAgentIds).toBeUndefined();

    const current = WorkspaceArchiveDeleteResponseSchema.parse({
      type: "workspace.archive.delete.response",
      payload: {
        requestId: "req-1",
        workspaceId: "workspace-1",
        accepted: false,
        error: "Workspace still has active agents",
        errorCode: "active_agents",
        activeAgentIds: ["agent-1", "agent-2"],
      },
    });
    expect(current.payload).toMatchObject({
      accepted: false,
      error: "Workspace still has active agents",
      errorCode: "active_agents",
      activeAgentIds: ["agent-1", "agent-2"],
    });
  });

  test("keeps server_info.features.archivedWorkspaceDeletion optional for older hosts", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {},
      }).features?.archivedWorkspaceDeletion,
    ).toBeUndefined();

    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: { archivedWorkspaceDeletion: true },
      }).features?.archivedWorkspaceDeletion,
    ).toBe(true);
  });

  test("keeps archivedAgentCount optional on the archived workspace payload", () => {
    const base = {
      workspaceId: "workspace-1",
      projectId: "project-1",
      projectName: "Repo",
      name: "Archived",
      branch: null,
      archivedAt: "2026-12-09T08:00:00.000Z",
      agents: [],
    };
    expect(ArchivedWorkspacePayloadSchema.parse(base).archivedAgentCount).toBeUndefined();
    expect(
      ArchivedWorkspacePayloadSchema.parse({ ...base, archivedAgentCount: 4 }).archivedAgentCount,
    ).toBe(4);
  });
});
