import { describe, expect, it, vi } from "vitest";
import { getAutocompleteFallbackIndex } from "@/components/ui/autocomplete-utils";
import { i18n } from "@/i18n/i18next";
import { UserComposerAttachmentSchema } from "@/stores/draft-store/state";
import {
  readSessionReferenceErrorCode,
  resolveWorkspaceSessionAttachments,
  sessionReferenceFailureKey,
} from "@/composer/attachments/session-references";
import {
  backSessionMentionPicker,
  buildSessionMentionLists,
  initialSessionMentionPicker,
  isReferenceableMentionSession,
  openSessionMentionProjects,
  openSessionMentionWorkspaces,
  selectSessionMentionProject,
  selectSessionMentionWorkspace,
  sessionMentionOptionsPosition,
  sessionReferenceDestination,
  sessionReferenceSubtitle,
  sessionReferenceWorkspaceId,
  type MentionSessionInput,
} from "./session-mention";

const notes = { id: "project-notes", title: "个人笔记" };
const paseo = { id: "project-paseo", title: "Paseo" };
const notesWorkspace = {
  id: "ws-notes",
  projectId: notes.id,
  title: "笔记工作区",
};
const toolsWorkspace = {
  id: "ws-tools",
  projectId: notes.id,
  title: "工具笔记",
};
const devWorkspace = {
  id: "ws-dev",
  projectId: paseo.id,
  title: "开发",
};
const hiddenWorkspace = {
  id: "ws-hidden",
  projectId: notes.id,
  title: "后台",
  background: true,
};
const archivingWorkspace = {
  id: "ws-archiving",
  projectId: notes.id,
  title: "归档中",
  archiving: true,
};

function session(input: MentionSessionInput): MentionSessionInput {
  return input;
}

function directory() {
  return {
    projects: [paseo, notes],
    workspaces: [notesWorkspace, toolsWorkspace, devWorkspace, hiddenWorkspace, archivingWorkspace],
  };
}

describe("session mention candidates", () => {
  it("lists more than eight sessions newest-first and opens that first row at the top", () => {
    const sessions = Array.from({ length: 9 }, (_, index) =>
      session({
        id: `session-${index}`,
        title: `会话 ${index}`,
        workspaceId: notesWorkspace.id,
        lastUserMessageAt: index === 0 ? null : index * 1_000,
      }),
    );
    sessions.push(
      session({
        id: "child",
        title: "子会话",
        workspaceId: notesWorkspace.id,
        parentAgentId: "parent",
        lastUserMessageAt: 1_000_000,
      }),
    );
    const listed = buildSessionMentionLists({
      ...directory(),
      sessions,
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set(),
      query: "",
    }).sessions;

    expect(listed.length).toBeGreaterThan(8);
    expect(listed.map((item) => item.id)).toEqual([
      "session-8",
      "session-7",
      "session-6",
      "session-5",
      "session-4",
      "session-3",
      "session-2",
      "session-1",
      "session-0",
    ]);
    expect(sessionMentionOptionsPosition()).toBe("below-input");
    expect(getAutocompleteFallbackIndex(listed.length, sessionMentionOptionsPosition())).toBe(0);
  });

  it("hides child, archived, background, internal, other-workspace, current, and selected sessions", () => {
    const current = session({
      id: "self",
      title: "当前",
      workspaceId: notesWorkspace.id,
      lastUserMessageAt: 500,
    });
    const sessions = [
      current,
      session({
        id: "visible",
        title: "可引用",
        workspaceId: notesWorkspace.id,
        lastUserMessageAt: 100,
      }),
      session({
        id: "chosen",
        title: "已选",
        workspaceId: notesWorkspace.id,
        lastUserMessageAt: 400,
      }),
      session({
        id: "child",
        title: "子会话",
        workspaceId: notesWorkspace.id,
        parentAgentId: "parent",
        lastUserMessageAt: 900,
      }),
      session({
        id: "archived",
        title: "已归档",
        workspaceId: notesWorkspace.id,
        archived: true,
        lastUserMessageAt: 800,
      }),
      session({
        id: "background",
        title: "后台",
        workspaceId: notesWorkspace.id,
        background: true,
        lastUserMessageAt: 700,
      }),
      session({
        id: "internal",
        title: "内部",
        workspaceId: notesWorkspace.id,
        internal: true,
        lastUserMessageAt: 600,
      }),
      session({
        id: "elsewhere",
        title: "其他工作区",
        workspaceId: devWorkspace.id,
        lastUserMessageAt: 1_000,
      }),
    ];

    expect(isReferenceableMentionSession(sessions[1]!, notesWorkspace.id)).toBe(true);
    expect(isReferenceableMentionSession(sessions[3]!, notesWorkspace.id)).toBe(false);
    const listed = buildSessionMentionLists({
      ...directory(),
      sessions,
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set(["self", "chosen"]),
      query: "",
    }).sessions;

    expect(listed.map((item) => item.id)).toEqual(["visible"]);
  });

  it("searches by title or id prefix and keeps the newest match first", () => {
    const listed = buildSessionMentionLists({
      ...directory(),
      sessions: [
        session({
          id: "aaa-old",
          title: "检查模型用量",
          workspaceId: notesWorkspace.id,
          lastUserMessageAt: 10,
        }),
        session({
          id: "bbb-new",
          title: "检查构建日志",
          workspaceId: notesWorkspace.id,
          lastUserMessageAt: 20,
        }),
        session({
          id: "ccc",
          title: "整理配置",
          workspaceId: notesWorkspace.id,
          lastUserMessageAt: 30,
        }),
      ],
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set(),
      query: "检查",
    }).sessions;

    expect(listed.map((item) => item.id)).toEqual(["bbb-new", "aaa-old"]);
    const byId = buildSessionMentionLists({
      ...directory(),
      sessions: [
        session({
          id: "abc123",
          title: "别的",
          workspaceId: notesWorkspace.id,
          lastUserMessageAt: 1,
        }),
        session({
          id: "zzz",
          title: "不匹配",
          workspaceId: notesWorkspace.id,
          lastUserMessageAt: 2,
        }),
      ],
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set(),
      query: "abc",
    }).sessions;
    expect(byId.map((item) => item.id)).toEqual(["abc123"]);
  });

  it("searches the raw title, display title, full id, and short id without missing duplicates", () => {
    const makeSession = (id: string, title: string | null, lastUserMessageAt = 0) =>
      session({ id, title, workspaceId: notesWorkspace.id, lastUserMessageAt });
    const options = {
      ...directory(),
      sessions: [
        makeSession("12345678-aaaa", "Build log", 30),
        makeSession("12345678-bbbb", "Build log", 20),
        makeSession("zzzz9999-cccc", null, 10),
      ],
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set<string>(),
    };
    const search = (query: string) => buildSessionMentionLists({ ...options, query }).sessions;

    expect(search("bUild").map((item) => item.id)).toEqual(["12345678-aaaa", "12345678-bbbb"]);
    expect(search("-bbbb").map((item) => item.id)).toEqual(["12345678-bbbb"]);
    expect(search("5678").map((item) => item.id)).toEqual(["12345678-aaaa", "12345678-bbbb"]);
    expect(search("9999").map((item) => item.id)).toEqual(["zzzz9999-cccc"]);
    expect(search("zzzz").map((item) => item.id)).toEqual(["zzzz9999-cccc"]);
    expect(search("nothing")).toEqual([]);
  });

  it("only shows short IDs for duplicate titles among available sessions, before filtering", () => {
    const makeSession = (id: string, title: string, extra?: Partial<MentionSessionInput>) =>
      session({ id, title, workspaceId: notesWorkspace.id, ...extra });
    const options = {
      ...directory(),
      sessions: [
        makeSession("12345678-first", "Same title"),
        makeSession("23456789-second", " Same title "),
        makeSession("34567890-unique", "Unique title"),
        makeSession("archived", "Unique title", { archived: true }),
        makeSession("elsewhere", "Unique title", { workspaceId: devWorkspace.id }),
        makeSession("selected", "Unique title"),
      ],
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set(["selected"]),
    };
    const search = (query: string) => buildSessionMentionLists({ ...options, query }).sessions;

    expect(search("")).toEqual([
      { id: "12345678-first", title: "Same title", description: "12345678" },
      { id: "23456789-second", title: "Same title", description: "23456789" },
      { id: "34567890-unique", title: "Unique title" },
    ]);
    expect(search("23456789")).toEqual([
      { id: "23456789-second", title: "Same title", description: "23456789" },
    ]);
    expect(search("34567890-unique")).toEqual([{ id: "34567890-unique", title: "Unique title" }]);
  });

  it("switches workspace directly and changes project only after a workspace is chosen", () => {
    const opened = initialSessionMentionPicker();
    const direct = openSessionMentionWorkspaces(opened, notes.id);
    expect(direct).toMatchObject({
      panel: "workspaces",
      projectId: null,
      workspaceId: null,
      pendingProjectId: notes.id,
      workspaceBack: "sessions",
    });
    const switched = selectSessionMentionWorkspace(direct, notes.id, toolsWorkspace.id);
    expect(switched).toEqual({
      panel: "sessions",
      projectId: notes.id,
      workspaceId: toolsWorkspace.id,
      pendingProjectId: null,
      workspaceBack: "sessions",
    });

    const projects = openSessionMentionProjects(switched);
    expect(projects.panel).toBe("projects");
    expect(projects.workspaceId).toBe(toolsWorkspace.id);
    const afterProject = selectSessionMentionProject(projects, paseo.id);
    expect(afterProject).toMatchObject({
      panel: "workspaces",
      workspaceBack: "projects",
      pendingProjectId: paseo.id,
      workspaceId: toolsWorkspace.id,
    });
    expect(backSessionMentionPicker(afterProject).panel).toBe("projects");
    const crossProject = selectSessionMentionWorkspace(afterProject, paseo.id, devWorkspace.id);
    expect(crossProject).toMatchObject({
      panel: "sessions",
      projectId: paseo.id,
      workspaceId: devWorkspace.id,
    });

    const choices = buildSessionMentionLists({
      ...directory(),
      sessions: [
        session({
          id: "notes-session",
          title: "笔记",
          workspaceId: notesWorkspace.id,
          lastUserMessageAt: 2,
        }),
        session({
          id: "dev-session",
          title: "开发会话",
          workspaceId: devWorkspace.id,
          lastUserMessageAt: 1,
        }),
      ],
      currentProjectId: notes.id,
      currentWorkspaceId: notesWorkspace.id,
      scopeProjectId: crossProject.projectId,
      scopeWorkspaceId: crossProject.workspaceId,
      pendingProjectId: paseo.id,
      excludeSessionIds: new Set(),
      query: "",
    });
    expect(choices.sessions.map((item) => item.id)).toEqual(["dev-session"]);
    expect(choices.workspaces.map((item) => item.id)).toEqual([devWorkspace.id]);
    expect(choices.projects.map((item) => item.id).sort()).toEqual([notes.id, paseo.id].sort());
  });

  it("hides background and archiving workspaces unless that workspace is current", () => {
    const listed = buildSessionMentionLists({
      ...directory(),
      sessions: [],
      currentProjectId: notes.id,
      currentWorkspaceId: hiddenWorkspace.id,
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: notes.id,
      excludeSessionIds: new Set(),
      query: "",
    });
    expect(listed.workspaces).toHaveLength(3);
    expect(listed.workspaces.map((item) => item.id)).toEqual(
      expect.arrayContaining([hiddenWorkspace.id, notesWorkspace.id, toolsWorkspace.id]),
    );
    expect(listed.workspaces.map((item) => item.id)).not.toContain(archivingWorkspace.id);
  });
});

describe("session reference source", () => {
  it("keeps an explicit source workspace and falls back for an old draft", () => {
    expect(sessionReferenceWorkspaceId("ws-dev", "ws-notes")).toBe("ws-dev");
    expect(sessionReferenceWorkspaceId(undefined, "ws-notes")).toBe("ws-notes");
    expect(sessionReferenceWorkspaceId("  ", "ws-notes")).toBe("ws-notes");
    expect(
      sessionReferenceDestination({ sourceWorkspaceId: "ws-dev", currentWorkspaceId: "ws-notes" }),
    ).toEqual({ workspaceId: "ws-dev", sameWorkspace: false });
    expect(
      sessionReferenceDestination({ sourceWorkspaceId: undefined, currentWorkspaceId: "ws-notes" }),
    ).toEqual({ workspaceId: "ws-notes", sameWorkspace: true });
    expect(
      sessionReferenceDestination({ sourceWorkspaceId: undefined, currentWorkspaceId: null }),
    ).toBe(null);
    expect(
      sessionReferenceSubtitle({
        agentId: "8391aa61ffff",
        sourceWorkspaceId: "ws-dev",
        currentWorkspaceId: "ws-notes",
        projectTitle: "Paseo",
        workspaceTitle: "开发",
      }),
    ).toBe("Paseo / 开发");
    expect(
      sessionReferenceSubtitle({
        agentId: "8391aa61ffff",
        currentWorkspaceId: "ws-notes",
      }),
    ).toBe("8391aa61");
  });

  it("parses an old draft without a source and a new draft with one", () => {
    expect(
      UserComposerAttachmentSchema.parse({
        kind: "workspace_session",
        agentId: "agent-old",
        title: "旧草稿",
      }),
    ).toEqual({ kind: "workspace_session", agentId: "agent-old", title: "旧草稿" });
    expect(
      UserComposerAttachmentSchema.parse({
        kind: "workspace_session",
        agentId: "agent-new",
        title: "跨工作区",
        workspaceId: "ws-dev",
      }),
    ).toEqual({
      kind: "workspace_session",
      agentId: "agent-new",
      title: "跨工作区",
      workspaceId: "ws-dev",
    });
  });

  it("submits the source workspace across projects and the current workspace for an old draft", async () => {
    const calls: Array<{ agentId: string; referenceWorkspaceId?: string }> = [];
    const client = {
      buildAgentForkContext: vi.fn(
        async (agentId: string, options?: { referenceWorkspaceId?: string }) => {
          calls.push({ agentId, referenceWorkspaceId: options?.referenceWorkspaceId });
          return { attachment: { type: "text", text: "context" } };
        },
      ),
    };

    await resolveWorkspaceSessionAttachments(
      [
        { kind: "workspace_session", agentId: "remote", title: "开发会话", workspaceId: "ws-dev" },
        { kind: "workspace_session", agentId: "legacy", title: "旧草稿" },
      ],
      client as unknown as NonNullable<Parameters<typeof resolveWorkspaceSessionAttachments>[1]>,
      "ws-notes",
    );

    expect(calls).toEqual([
      { agentId: "remote", referenceWorkspaceId: "ws-dev" },
      { agentId: "legacy", referenceWorkspaceId: "ws-notes" },
    ]);
  });

  it("localizes known reference failures, hides internal details, and keeps the original error", async () => {
    const cases = [
      ["not_found", "workspace.sessionOrganization.referenceNotFound"],
      ["archived", "workspace.sessionOrganization.referenceArchived"],
      ["child", "workspace.sessionOrganization.referenceChild"],
      ["background", "workspace.sessionOrganization.referenceBackground"],
      ["internal", "workspace.sessionOrganization.referenceInternal"],
      ["workspace_mismatch", "workspace.sessionOrganization.referenceWorkspaceMismatch"],
    ] as const;

    for (const [code, key] of cases) {
      const original = Object.assign(new Error(`/private/daemon/path ${code}`), {
        errorCode: code,
      });
      const client = {
        buildAgentForkContext: vi.fn(async () => {
          throw original;
        }),
      };
      let failure: (Error & { cause?: unknown; errorCode?: string }) | undefined;
      try {
        await resolveWorkspaceSessionAttachments(
          [{ kind: "workspace_session", agentId: "a", title: "Server B" }],
          client as unknown as NonNullable<
            Parameters<typeof resolveWorkspaceSessionAttachments>[1]
          >,
          "ws-notes",
        );
      } catch (error) {
        failure = error as Error & { cause?: unknown; errorCode?: string };
      }
      expect(failure).toBeInstanceOf(Error);
      expect(failure?.message).toBe(i18n.t(key, { name: "Server B" }));
      expect(failure?.message).not.toContain("/private/daemon/path");
      expect(failure?.cause).toBe(original);
      expect(failure?.errorCode).toBe(code);
      expect(sessionReferenceFailureKey(original)).toBe(key);
    }
  });

  it("falls back to generic copy for unknown codes and old daemons without a code", async () => {
    const genericKey = "workspace.sessionOrganization.referenceUnavailable";
    const unknown = Object.assign(new Error("internal detail"), { errorCode: "future_reason" });
    const legacy = new Error("The referenced session is unavailable in this workspace.");

    expect(readSessionReferenceErrorCode(unknown)).toBe("future_reason");
    expect(readSessionReferenceErrorCode(legacy)).toBeNull();
    expect(sessionReferenceFailureKey(unknown)).toBe(genericKey);
    expect(sessionReferenceFailureKey(legacy)).toBe(genericKey);
    expect(
      readSessionReferenceErrorCode(Object.assign(new Error("rpc"), { code: "archived" })),
    ).toBe("archived");

    for (const original of [unknown, legacy]) {
      const client = {
        buildAgentForkContext: vi.fn(async () => {
          throw original;
        }),
      };
      await expect(
        resolveWorkspaceSessionAttachments(
          [{ kind: "workspace_session", agentId: "a", title: "Server B" }],
          client as unknown as NonNullable<
            Parameters<typeof resolveWorkspaceSessionAttachments>[1]
          >,
          "ws-notes",
        ),
      ).rejects.toMatchObject({
        message: i18n.t(genericKey, { name: "Server B" }),
        cause: original,
      });
    }
  });
});
