import { describe, expect, it } from "vitest";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { SessionState } from "@/stores/session-store";
import { buildSessionMentionLists } from "@/composer/session-mention";
import { readMentionDirectory } from "./use-agent-autocomplete";

function agent(input: {
  id: string;
  workspaceId?: string;
  title?: string | null;
  archivedAt?: Date | null;
  background?: boolean;
  labels?: Record<string, string>;
  parentAgentId?: string | null;
  lastUserMessageAt?: Date | null;
}) {
  return {
    id: input.id,
    title: input.title ?? null,
    workspaceId: input.workspaceId ?? "ws-1",
    archivedAt: input.archivedAt ?? null,
    background: input.background ?? false,
    labels: input.labels ?? {},
    parentAgentId: input.parentAgentId ?? null,
    lastUserMessageAt: input.lastUserMessageAt ?? null,
  };
}

describe("session mention directory", () => {
  it("uses authoritative agents only and filters self, archived, background, and children", () => {
    const state = {
      agents: new Map(
        [
          agent({ id: "self", title: "Current", lastUserMessageAt: new Date(9_000) }),
          agent({ id: "newest", title: "Newest", lastUserMessageAt: new Date(8_000) }),
          agent({ id: "older", title: "Older", lastUserMessageAt: new Date(7_000) }),
          agent({
            id: "archived",
            title: "Archived",
            archivedAt: new Date(1_000),
            lastUserMessageAt: new Date(10_000),
          }),
          agent({ id: "background", title: "Background", background: true }),
          agent({
            id: "child",
            title: "Child",
            labels: { [PARENT_AGENT_ID_LABEL]: "newest" },
            lastUserMessageAt: new Date(11_000),
          }),
          agent({ id: "other-workspace", workspaceId: "ws-2", title: "Elsewhere" }),
        ].map((entry) => [entry.id, entry]),
      ),
      // Fetched-by-id details are not the directory and must never become candidates.
      agentDetails: new Map([
        ["details-only", agent({ id: "details-only", title: "Details only" })],
      ]),
      workspaces: new Map([
        ["ws-1", { id: "ws-1", projectId: "p1", title: "Main workspace", name: "main" }],
      ]),
      projects: new Map([
        ["p1", { projectId: "p1", projectDisplayName: "Project", projectCustomName: null }],
      ]),
    } as unknown as SessionState;

    const directory = readMentionDirectory(state, "ws-1");
    expect(directory.currentProjectId).toBe("p1");
    expect(directory.sessions.map((session) => session.id)).not.toContain("details-only");
    expect(directory.sessions.find((session) => session.id === "child")?.parentAgentId).toBe(
      "newest",
    );

    const listed = buildSessionMentionLists({
      projects: directory.projects,
      workspaces: directory.workspaces,
      sessions: directory.sessions,
      currentProjectId: directory.currentProjectId,
      currentWorkspaceId: "ws-1",
      scopeProjectId: null,
      scopeWorkspaceId: null,
      pendingProjectId: null,
      excludeSessionIds: new Set(["self"]),
      query: "",
    });
    expect(listed.sessions.map((session) => session.id)).toEqual(["newest", "older"]);
  });
});
