import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { intersectSessionScopes, normalizeScopePath, SessionAuthorization } from "./index.js";
import { TestAgentStorage as AgentStorage } from "../test-utils/agent-storage.js";
import { runAccessAdmission } from "../plugins/access-policy.js";
import type { RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import {
  checkInboundScope,
  createSessionScopeResolver,
  filterOutboundScope,
} from "../session/session-scope-guard.js";

async function makeTempRoot(prefix: string): Promise<string> {
  return createTempDir(prefix);
}

describe("SessionScope path normalization and matching", () => {
  test("matches on path boundaries, rejects sibling prefixes/traversal, and resolves symlinks or junctions via SessionAuthorization", async () => {
    const root = await makeTempRoot("paseo-scope-path-");
    const dirA = path.join(root, "a");
    const dirASibling = path.join(root, "ab");
    const dirB = path.join(root, "b");
    const link = path.join(dirA, "escape");
    await Promise.all([
      mkdir(path.join(dirA, "sub"), { recursive: true }),
      mkdir(dirASibling, { recursive: true }),
      mkdir(dirB, { recursive: true }),
    ]);
    await writeFile(path.join(dirB, "secret.txt"), "secret");
    await symlink(dirB, link, process.platform === "win32" ? "junction" : "dir");

    const auth = new SessionAuthorization(["workspace.read"], { pathPrefixes: [`${dirA}/`] });
    expect(auth.allowsPath(dirA)).toBe(true);
    expect(auth.allowsPath(path.join(dirA, "sub", "file.ts"))).toBe(true);
    expect(auth.allowsPath(dirASibling)).toBe(false);
    expect(auth.allowsPath(path.join(dirASibling, "secret.txt"))).toBe(false);
    expect(auth.allowsPath(path.join(dirA, "..", "b", "secret.txt"))).toBe(false);
    expect(auth.allowsPath(`${dirA}/sub/../..`)).toBe(false);
    expect(auth.allowsPath(path.join(link, "secret.txt"))).toBe(false);
    expect(auth.allowsPath(path.join(link, "nonexistent.txt"))).toBe(false);

    const authB = new SessionAuthorization(["workspace.read"], { pathPrefixes: [dirB] });
    const expectedNormalized = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    expect(authB.allowsPath(path.join(link, "secret.txt"))).toBe(true);
    expect(auth.allowsPath(path.join(dirA, "sub"))).toBe(true);
    expect(normalizeScopePath("/")).toBe(expectedNormalized(path.parse(path.resolve("/")).root));
  });
});

describe("intersectSessionScopes", () => {
  test("narrows monotonically across dimensions and fails closed on disjoint sets", () => {
    const expectedNormalized = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    const repo = path.resolve(path.sep, "repo");
    const repoSub = path.join(repo, "sub");
    const repoA = path.join(repo, "a");
    const repoAB = path.join(repo, "ab");
    const repoB = path.join(repo, "b");
    expect(intersectSessionScopes(undefined, undefined)).toBeUndefined();
    expect(intersectSessionScopes(undefined, { projectIds: ["p1"] })).toEqual({
      projectIds: ["p1"],
    });
    expect(
      intersectSessionScopes(
        { projectIds: ["p1", "p2"], workspaceIds: ["w1", "w2"], pathPrefixes: [repo] },
        { projectIds: ["p2", "p3"], workspaceIds: ["w2"], pathPrefixes: [repoSub] },
      ),
    ).toEqual({
      projectIds: ["p2"],
      workspaceIds: ["w2"],
      pathPrefixes: [expectedNormalized(repoSub)],
    });
    // Commutative path intersection
    expect(intersectSessionScopes({ pathPrefixes: [repoSub] }, { pathPrefixes: [repo] })).toEqual({
      pathPrefixes: [expectedNormalized(repoSub)],
    });
    // Disjoint intersections produce empty arrays (fail-closed)
    expect(
      intersectSessionScopes(
        { projectIds: ["p1"], pathPrefixes: [repoA] },
        { projectIds: ["p2"], pathPrefixes: [repoB] },
      ),
    ).toEqual({ projectIds: [], pathPrefixes: [] });
    expect(intersectSessionScopes({ pathPrefixes: [repoA] }, { pathPrefixes: [repoAB] })).toEqual({
      pathPrefixes: [],
    });
    expect(intersectSessionScopes({ pathPrefixes: [repoA] }, { pathPrefixes: [] })).toEqual({
      pathPrefixes: [],
    });
  });
});

describe("SessionAuthorization scope enforcement", () => {
  test("treats omitted dimensions as unrestricted, empty arrays as fail-closed, and ANDs all dimensions", () => {
    const empty = new SessionAuthorization(["workspace.read"], {
      projectIds: [],
      workspaceIds: [],
      pathPrefixes: [],
    });
    expect(empty.allowsPath("/repo/a")).toBe(false);
    expect(empty.allowsProject({ id: "p1", path: "/repo/a" })).toBe(false);
    expect(empty.allowsWorkspace({ id: "w1", projectId: "p1", cwd: "/repo/a" })).toBe(false);
    expect(empty.allowsLocation({ workspaceId: "w1", projectId: "p1", cwd: "/repo/a" })).toBe(
      false,
    );

    const combined = new SessionAuthorization(["workspace.read"], {
      projectIds: ["p1"],
      pathPrefixes: ["/repo/a"],
    });
    expect(combined.allowsWorkspace({ id: "w1", projectId: "p1", cwd: "/repo/a/ws" })).toBe(true);
    expect(combined.allowsWorkspace({ id: "w2", projectId: "p2", cwd: "/repo/a/ws" })).toBe(false);
    expect(combined.allowsWorkspace({ id: "w3", projectId: "p1", cwd: "/repo/ab" })).toBe(false);
    expect(combined.allowsLocation({ workspaceId: "w1", projectId: null, cwd: "/repo/a/ws" })).toBe(
      false,
    );

    const wsOnly = new SessionAuthorization(["workspace.read"], { workspaceIds: ["w1"] });
    expect(wsOnly.allowsProject({ id: "p1", hasAllowedWorkspace: true })).toBe(true);
    expect(wsOnly.allowsProject({ id: "p2", hasAllowedWorkspace: false })).toBe(false);
    expect(wsOnly.allowsProject({ id: "p3" })).toBe(false);
  });
});

describe("runAccessAdmission", () => {
  test("assembles origin/request uniformly, preserves permission ceiling, and intersects scopes", async () => {
    const expectedNormalized = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    const repo = path.resolve(path.sep, "repo");
    const repoA = path.join(repo, "a");
    const other = path.resolve(path.sep, "other");
    let seenRequest: unknown;
    let seenOrigin: unknown;
    const finalized = await runAccessAdmission({
      authMethod: "plugin",
      transport: "http",
      originTransport: "direct",
      resumed: false,
      accountId: "acc_alice",
      permissions: ["daemon.read", "workspace.read", "workspace.write"],
      permissionCeiling: ["daemon.read", "workspace.read"],
      scope: { pathPrefixes: [repo] },
      sessionMetadata: { tier: "collab" },
      resolveActorAccount: (id) => ({
        id: id ?? "system",
        service: false,
        label: "Alice",
        permissions: ["daemon.read", "workspace.read"],
        metadata: {},
      }),
      checkAccessAdmitBefore: async (request, context) => {
        seenRequest = request;
        seenOrigin = context.origin;
        return {
          kind: "allow",
          // Attempt to widen both ceiling and path prefix; admission must intersect, not replace.
          permissions: ["daemon.read", "workspace.read", "workspace.write"],
          scope: { pathPrefixes: [repoA, other], projectIds: ["proj_a"] },
          sessionMetadata: { tier: "collab", narrowed: true },
        };
      },
      refresh: ({ permissionCeiling }) => ({
        kind: "admitted",
        permissions: permissionCeiling,
      }),
    });

    expect(seenRequest).toMatchObject({
      transport: "http",
      scope: { pathPrefixes: [repo] },
      sessionMetadata: { tier: "collab" },
    });
    expect(seenOrigin).toEqual({ transport: "direct", sessionMetadata: { tier: "collab" } });
    expect(finalized).toMatchObject({
      kind: "admitted",
      permissions: ["daemon.read", "workspace.read"],
      permissionCeiling: ["daemon.read", "workspace.read"],
      scope: { pathPrefixes: [expectedNormalized(repoA)], projectIds: ["proj_a"] },
      sessionMetadata: { tier: "collab", narrowed: true },
    });

    const cancelled = await runAccessAdmission({
      authMethod: "plugin",
      transport: "direct",
      originTransport: "direct",
      resumed: false,
      permissions: ["workspace.read"],
      resolveActorAccount: () => ({
        id: "system",
        service: true,
        label: "System",
        permissions: [],
        metadata: {},
      }),
      checkAccessAdmitBefore: async () => ({
        kind: "allow",
        permissions: ["workspace.read"],
      }),
      isCancelled: () => true,
    });
    expect(cancelled).toBeNull();
  });
});

function makeTestResolver(
  authorization: SessionAuthorization,
  overrides?: Partial<Parameters<typeof createSessionScopeResolver>[0]>,
) {
  return createSessionScopeResolver({
    authorization,
    listProjects: async () => [],
    listWorkspaces: async () => [],
    peekWorkspacesAtSync: () => [],
    getAgent: async () => undefined,
    getAgentSync: () => undefined,
    getAgentsByHandle: async () => [],
    listActiveWorkspaceIdsForProject: async () => [],
    getTerminal: () => undefined,
    getScheduleTarget: async () => undefined,
    ...overrides,
  });
}

describe("an unavailable ownership lookup", () => {
  const root = path.resolve("/srv/owned");
  const inside = path.join(root, "src");
  const granted = { id: "ws-granted", projectId: "prj", cwd: root };

  test.each([
    { grant: "workspace", scope: { workspaceIds: ["ws-granted"] } },
    { grant: "project", scope: { projectIds: ["prj"] } },
  ])("denies every path that a $grant grant would otherwise cover", async ({ scope }) => {
    async function answers(saved: readonly never[] | undefined) {
      const resolver = makeTestResolver(new SessionAuthorization(["workspace.read"], scope), {
        listProjects: async () => [{ id: "prj", path: root }],
        listWorkspaces: async () => [granted],
        peekWorkspacesAtSync: () => saved,
      });
      await resolver.refresh();
      return {
        rawPath: resolver.allowsRawPath(inside),
        relative: resolver.allowsCwdAndOptionalRelative(root, "src"),
        schedule: resolver.allowsScheduleTargetSync({ type: "new-agent", cwd: inside }),
      };
    }

    expect(await answers([])).toEqual({ rawPath: true, relative: true, schedule: true });
    expect(await answers(undefined)).toEqual({ rawPath: false, relative: false, schedule: false });
  });

  test("leaves a location without a known project out of a project grant", async () => {
    const resolver = makeTestResolver(
      new SessionAuthorization(["workspace.read"], { projectIds: ["prj"] }),
      {
        listProjects: async () => [{ id: "prj", path: root }],
        peekWorkspacesAtSync: () => undefined,
      },
    );
    await resolver.refresh();

    expect(resolver.allowsLocationSync({ cwd: inside })).toBe(false);
    expect(resolver.allowsLocationSync({ cwd: inside, projectId: "prj" })).toBe(true);
  });
});

describe("ownership of a directory saved twice", () => {
  const cwd = path.resolve("/srv/twice");
  const createdAt = "2026-03-01T00:00:00.000Z";
  const first = { id: "ws-a", projectId: "prj", cwd, createdAt };
  const second = { id: "ws-b", projectId: "prj", cwd, createdAt };

  test.each([
    { listed: first, saved: second },
    { listed: second, saved: first },
  ])(
    "gives equally old workspaces to the lower ID when $saved.id is only saved",
    async ({ listed, saved }) => {
      async function allows(workspaceId: string): Promise<boolean> {
        const resolver = makeTestResolver(
          new SessionAuthorization(["workspace.read"], { workspaceIds: [workspaceId] }),
          { listWorkspaces: async () => [listed], peekWorkspacesAtSync: () => [saved] },
        );
        await resolver.refresh();
        const result = await checkInboundScope(
          { type: "checkout_status_request", requestId: "status", cwd },
          resolver,
        );
        return result.allowed;
      }

      expect(await allows("ws-a")).toBe(true);
      expect(await allows("ws-b")).toBe(false);
    },
  );
});

describe("filterOutboundScope worktree lists", () => {
  test("drops linked worktrees outside allowed pathPrefixes", async () => {
    const root = await makeTempRoot("paseo-wt-scope-");
    const allowedWt = path.join(root, "repo-a");
    const siblingWt = path.join(root, "repo-b");
    const resolver = makeTestResolver(
      new SessionAuthorization(["workspace.read"], { pathPrefixes: [allowedWt] }),
    );

    const paseoList = filterOutboundScope(
      {
        type: "paseo_worktree_list_response",
        payload: {
          requestId: "r1",
          error: null,
          worktrees: [
            { worktreePath: allowedWt, createdAt: "2026-01-01T00:00:00.000Z" },
            { worktreePath: siblingWt, createdAt: "2026-01-01T00:00:00.000Z" },
          ],
        },
      },
      resolver,
    );
    expect(
      paseoList?.type === "paseo_worktree_list_response" &&
        paseoList.payload.worktrees.map((w) => w.worktreePath),
    ).toEqual([allowedWt]);

    const checkoutList = filterOutboundScope(
      {
        type: "checkout.worktrees.list.response",
        payload: {
          requestId: "r2",
          cwd: allowedWt,
          error: null,
          worktrees: [
            {
              path: allowedWt,
              branchName: "main",
              head: "abc",
              createdAt: "2026-01-01T00:00:00.000Z",
              containsCwd: true,
            },
            {
              path: siblingWt,
              branchName: "other",
              head: "def",
              createdAt: "2026-01-01T00:00:00.000Z",
              containsCwd: false,
            },
          ],
        },
      },
      resolver,
    );
    expect(
      checkoutList?.type === "checkout.worktrees.list.response" &&
        checkoutList.payload.worktrees.map((w) => w.path),
    ).toEqual([allowedWt]);
  });

  test("fails closed on unimported/conflicting resume handles, missing import targets, disjoint projectIds+workspaceIds, and partial project removal", async () => {
    const root = await makeTempRoot("paseo-resume-scope-");
    const allowedDir = path.join(root, "dirA");
    const deniedDir = path.join(root, "dirB");
    const resolver = makeTestResolver(
      new SessionAuthorization(["agent.create", "workspace.manage"], {
        pathPrefixes: [allowedDir],
      }),
      {
        getAgentsByHandle: async (handle) =>
          handle.sessionId === "conflicting-session"
            ? [
                { workspaceId: "wsA", cwd: allowedDir },
                { workspaceId: "wsB", cwd: deniedDir },
              ]
            : [],
      },
    );

    const resumeUnknown = await checkInboundScope(
      {
        type: "resume_agent_request",
        requestId: "r-resume",
        handle: { provider: "claude", sessionId: "unimported-foreign-handle" },
        overrides: { cwd: allowedDir },
      },
      resolver,
    );
    expect(resumeUnknown.allowed).toBe(false);

    const resumeConflicting = await checkInboundScope(
      {
        type: "resume_agent_request",
        requestId: "r-resume-conflict",
        handle: {
          provider: "claude",
          sessionId: "conflicting-session",
          nativeHandle: "allowed-native",
        },
      },
      resolver,
    );
    expect(resumeConflicting.allowed).toBe(false);

    const importMissingTarget = await checkInboundScope(
      {
        type: "import_agent_request",
        requestId: "r-import",
        provider: "claude",
        providerHandleId: "foreign-handle",
      },
      resolver,
    );
    expect(importMissingTarget.allowed).toBe(false);

    // Adding projectIds: [pB] to workspaceIds: [wsA] must NOT grant access to project pB.
    const disjointAuth = new SessionAuthorization(["workspace.read"], {
      workspaceIds: ["wsA"],
      projectIds: ["pB"],
    });
    expect(disjointAuth.allowsProject({ id: "pB", hasAllowedWorkspace: false })).toBe(false);
    expect(disjointAuth.allowsProject({ id: "pB" })).toBe(false);
    expect(disjointAuth.allowsProject({ id: "pB", hasAllowedWorkspace: true })).toBe(true);

    // Project removal must fail closed when the project also contains an out-of-scope workspace.
    const projectResolver = makeTestResolver(
      new SessionAuthorization(["workspace.manage"], { workspaceIds: ["wsA"] }),
      {
        listProjects: async () => [{ id: "pShared", path: root }],
        listWorkspaces: async () => [
          { id: "wsA", projectId: "pShared", cwd: allowedDir },
          { id: "wsB", projectId: "pShared", cwd: deniedDir },
        ],
        listActiveWorkspaceIdsForProject: async () => ["wsA", "wsB"],
      },
    );
    await projectResolver.refresh();
    expect(projectResolver.allowsProjectId("pShared")).toBe(true);
    const removeShared = await checkInboundScope(
      { type: "project.remove.request", requestId: "r-rm", projectId: "pShared" },
      projectResolver,
    );
    expect(removeShared.allowed).toBe(false);

    // Real AgentStorage nativeHandle alias lookup matches unarchiveAgentByHandle semantics.
    const storageRoot = await makeTempRoot("paseo-alias-storage-");
    const storage = new AgentStorage(storageRoot, createTestLogger());
    await storage.upsert({
      id: "agent-b-alias",
      provider: "claude",
      cwd: deniedDir,
      workspaceId: "wsB",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      persistence: { provider: "claude", sessionId: "real-session-b", nativeHandle: "alias-id" },
      title: "Alias B",
      status: "idle",
      mode: "default",
      model: "default",
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: false,
        supportsMcpServers: false,
        supportsReasoningStream: false,
      },
      pendingPermissions: [],
      labels: {},
    });
    const aliasResolver = makeTestResolver(
      new SessionAuthorization(["agent.create"], { pathPrefixes: [allowedDir] }),
      {
        getAgentsByHandle: async (handle) => [
          { workspaceId: "wsA", cwd: allowedDir },
          ...(await storage.listByProviderSession(handle.provider, handle.sessionId)).map((r) => ({
            workspaceId: r.workspaceId,
            cwd: r.cwd,
          })),
        ],
      },
    );
    const resumeAlias = await checkInboundScope(
      {
        type: "resume_agent_request",
        requestId: "r-resume-alias",
        handle: { provider: "claude", sessionId: "alias-id", nativeHandle: "allowed-native" },
      },
      aliasResolver,
    );
    expect(resumeAlias.allowed).toBe(false);

    // terminal_stream_exit relies on the owned stream's captured allow() predicate so normal exits
    // are not dropped after the worker manager removes the terminal record.
    const exitFrame = filterOutboundScope(
      { type: "terminal_stream_exit", payload: { terminalId: "gone-after-exit" } },
      resolver,
    );
    expect(exitFrame).toEqual({
      type: "terminal_stream_exit",
      payload: { terminalId: "gone-after-exit" },
    });
  });
});

describe("room session scope", () => {
  const now = "2026-12-22T08:00:00.000Z";
  const locations = {
    a: { workspaceId: "ws-in", cwd: "/repo/in/a" },
    b: { workspaceId: "ws-in", cwd: "/repo/in/b" },
    c: { workspaceId: "ws-out", cwd: "/repo/out/c" },
  } as const;
  const roomMembers = new Map<string, readonly string[]>([
    ["in", ["a", "b"]],
    ["mixed", ["a", "c"]],
    ["outside", ["c"]],
    ["empty", []],
  ]);

  const scopedResolver = () =>
    makeTestResolver(
      new SessionAuthorization(["workspace.read", "workspace.write", "workspace.manage"], {
        workspaceIds: ["ws-in"],
      }),
      {
        getRoomMemberIds: (roomId) => roomMembers.get(roomId) ?? null,
        getAgent: async (agentId) => locations[agentId as keyof typeof locations],
        getAgentSync: (agentId) => locations[agentId as keyof typeof locations],
      },
    );

  const summary = (id: string, members: readonly string[]): RoomSummary => ({
    id,
    name: id,
    purpose: null,
    paused: "none",
    members: members.map((agentId) => ({
      agentId,
      handle: agentId,
      title: agentId,
      joinedAt: now,
    })),
    unreadMentionCount: 0,
    lastMessage: null,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  });
  const message: RoomMessage = {
    id: "msg-1",
    roomId: "in",
    seq: 1,
    author: { kind: "human" },
    text: "hello",
    createdAt: now,
  };

  test("requires at least one member and every member location inside the scope", async () => {
    const resolver = scopedResolver();
    await expect(resolver.allowsRoomId("in")).resolves.toBe(true);
    await expect(resolver.allowsRoomId("mixed")).resolves.toBe(false);
    await expect(resolver.allowsRoomId("outside")).resolves.toBe(false);
    await expect(resolver.allowsRoomId("empty")).resolves.toBe(false);
    await expect(resolver.allowsRoomId("missing")).resolves.toBe(false);

    const inspectIn = await checkInboundScope(
      { type: "room.inspect.request", requestId: "r-in", roomId: "in" },
      resolver,
    );
    expect(inspectIn.allowed).toBe(true);
    for (const roomId of ["mixed", "outside", "empty", "missing"]) {
      await expect(
        checkInboundScope(
          { type: "room.inspect.request", requestId: `r-${roomId}`, roomId },
          resolver,
        ),
      ).resolves.toEqual({ allowed: false, reason: `Room not found: ${roomId}` });
    }
    await expect(
      checkInboundScope(
        {
          type: "room.create.request",
          requestId: "create-ok",
          name: "Scoped",
          memberAgentIds: ["a", "b"],
        },
        resolver,
      ),
    ).resolves.toEqual({ allowed: true });
    await expect(
      checkInboundScope(
        {
          type: "room.create.request",
          requestId: "create-bad",
          name: "Scoped",
          memberAgentIds: ["a", "c"],
        },
        resolver,
      ),
    ).resolves.toEqual({ allowed: false, reason: "Agent not found: c" });
    await expect(
      checkInboundScope(
        {
          type: "room.create.request",
          requestId: "create-dispatch-outside",
          name: "Scoped dispatch",
          memberAgentIds: ["a"],
          dispatch: { workspaceId: "ws-out" },
        },
        resolver,
      ),
    ).resolves.toEqual({
      allowed: false,
      reason: "Workspace ws-out is outside session scope",
    });
    await expect(
      checkInboundScope(
        {
          type: "room.add_member.request",
          requestId: "add-bad",
          roomId: "in",
          agentId: "c",
        },
        resolver,
      ),
    ).resolves.toEqual({ allowed: false, reason: "Agent not found: c" });
    await expect(
      checkInboundScope(
        {
          type: "room.add_member.request",
          requestId: "add-mixed",
          roomId: "mixed",
          agentId: "a",
        },
        resolver,
      ),
    ).resolves.toEqual({ allowed: false, reason: "Room not found: mixed" });

    for (const msg of [
      { type: "room.post.request" as const, requestId: "post", roomId: "mixed", text: "x" },
      {
        type: "room.update.request" as const,
        requestId: "update",
        roomId: "mixed",
        description: "x",
      },
      {
        type: "room.remove_member.request" as const,
        requestId: "remove",
        roomId: "mixed",
        agentId: "a",
      },
      {
        type: "room.set_paused.request" as const,
        requestId: "pause",
        roomId: "mixed",
        paused: true,
      },
      { type: "room.mark_seen.request" as const, requestId: "seen", roomId: "mixed" },
      { type: "room.delete.request" as const, requestId: "delete", roomId: "mixed" },
    ]) {
      await expect(checkInboundScope(msg, resolver)).resolves.toEqual({
        allowed: false,
        reason: "Room not found: mixed",
      });
    }

    const owner = makeTestResolver(
      new SessionAuthorization(["workspace.read", "workspace.write", "workspace.manage"]),
      { getRoomMemberIds: (roomId) => roomMembers.get(roomId) ?? null },
    );
    await expect(owner.allowsRoomId("mixed")).resolves.toBe(true);
    await expect(owner.allowsRoomId("empty")).resolves.toBe(true);
    await expect(owner.allowsRoomId("missing")).resolves.toBe(true);
  });

  test("filters room response collections and events before session subscription distribution", () => {
    const resolver = scopedResolver();
    const inRoom = summary("in", ["a", "b"]);
    const mixedRoom = summary("mixed", ["a", "c"]);
    const emptyRoom = summary("empty", []);

    const list = filterOutboundScope(
      {
        type: "room.list.response",
        payload: {
          requestId: "list",
          rooms: [inRoom, mixedRoom, emptyRoom],
          nextCursor: null,
          error: null,
        },
      },
      resolver,
    );
    expect(
      list?.type === "room.list.response" && list.payload.rooms.map((room) => room.id),
    ).toEqual(["in"]);

    const inspect = filterOutboundScope(
      {
        type: "room.inspect.response",
        payload: {
          requestId: "inspect",
          room: {
            ...mixedRoom,
            messages: [],
            hasEarlierMessages: false,
          },
          error: null,
        },
      },
      resolver,
    );
    expect(inspect).toMatchObject({
      type: "room.inspect.response",
      payload: {
        room: null,
        error: "Room not found: mixed",
        errorCode: "room_not_found",
      },
    });

    for (const event of [
      { type: "room.updated" as const, payload: { room: mixedRoom } },
      {
        type: "room.message" as const,
        payload: { roomId: "mixed", message: { ...message, roomId: "mixed" }, room: mixedRoom },
      },
      {
        type: "room.members_updated" as const,
        payload: {
          roomId: "mixed",
          members: mixedRoom.members,
          room: mixedRoom,
        },
      },
      {
        type: "room.activity" as const,
        payload: {
          roomId: "mixed",
          room: mixedRoom,
          activity: {
            roomId: "mixed",
            agentId: "a",
            handle: "a",
            title: "A",
            phase: "streaming" as const,
            text: "Working",
            updatedAt: now,
          },
        },
      },
      {
        type: "room.mention" as const,
        payload: { roomId: "mixed", room: mixedRoom, message: { ...message, roomId: "mixed" } },
      },
      {
        type: "room.deleted" as const,
        payload: { roomId: "mixed", memberAgentIds: ["a", "c"] },
      },
      { type: "room.deleted" as const, payload: { roomId: "mixed" } },
    ]) {
      expect(filterOutboundScope(event, resolver)).toBeNull();
    }
    expect(
      filterOutboundScope({ type: "room.updated", payload: { room: inRoom } }, resolver),
    ).not.toBeNull();
    expect(
      filterOutboundScope(
        { type: "room.deleted", payload: { roomId: "in", memberAgentIds: ["a", "b"] } },
        resolver,
      ),
    ).not.toBeNull();

    const owner = makeTestResolver(new SessionAuthorization(["workspace.read"]));
    expect(
      filterOutboundScope({ type: "room.updated", payload: { room: mixedRoom } }, owner),
    ).toEqual({ type: "room.updated", payload: { room: mixedRoom } });
  });
});
