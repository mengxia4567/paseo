import { compareNames } from "@/utils/collation";

export type SessionMentionPanel = "sessions" | "projects" | "workspaces";

/** Candidate scope inside the @ menu. Null project and workspace follow the open composer. */
export interface SessionMentionPicker {
  panel: SessionMentionPanel;
  projectId: string | null;
  workspaceId: string | null;
  pendingProjectId: string | null;
  workspaceBack: "sessions" | "projects";
}

export interface MentionProjectInput {
  id: string;
  title: string;
}

export interface MentionWorkspaceInput {
  id: string;
  projectId: string | null;
  title: string;
  background?: boolean;
  archiving?: boolean;
}

export interface MentionSessionInput {
  id: string;
  title: string | null;
  workspaceId?: string;
  archived?: boolean;
  background?: boolean;
  internal?: boolean;
  parentAgentId?: string | null;
  lastUserMessageAt?: number | null;
}

export interface SessionMentionChoice {
  id: string;
  title: string;
  current: boolean;
}

export interface SessionMentionSessionChoice {
  id: string;
  title: string;
  description?: string;
}

export interface SessionMentionLists {
  projectId: string | null;
  workspaceId: string | null;
  projectTitle: string;
  workspaceTitle: string;
  pendingProjectTitle: string;
  projects: SessionMentionChoice[];
  workspaces: SessionMentionChoice[];
  sessions: SessionMentionSessionChoice[];
}

export function initialSessionMentionPicker(): SessionMentionPicker {
  return {
    panel: "sessions",
    projectId: null,
    workspaceId: null,
    pendingProjectId: null,
    workspaceBack: "sessions",
  };
}

/** The project button opens the same-host project list and does not change candidates. */
export function openSessionMentionProjects(state: SessionMentionPicker): SessionMentionPicker {
  return { ...state, panel: "projects", pendingProjectId: null };
}

/** The current project's workspace button lists that project's workspaces directly. */
export function openSessionMentionWorkspaces(
  state: SessionMentionPicker,
  projectId: string | null,
): SessionMentionPicker {
  return {
    ...state,
    panel: "workspaces",
    pendingProjectId: projectId,
    workspaceBack: "sessions",
  };
}

export function selectSessionMentionProject(
  state: SessionMentionPicker,
  projectId: string,
): SessionMentionPicker {
  return {
    ...state,
    panel: "workspaces",
    pendingProjectId: projectId,
    workspaceBack: "projects",
  };
}

/** Choosing a workspace only replaces the candidate scope. */
export function selectSessionMentionWorkspace(
  state: SessionMentionPicker,
  projectId: string | null,
  workspaceId: string,
): SessionMentionPicker {
  return {
    panel: "sessions",
    projectId,
    workspaceId,
    pendingProjectId: null,
    workspaceBack: "sessions",
  };
}

export function backSessionMentionPicker(state: SessionMentionPicker): SessionMentionPicker {
  if (state.panel === "workspaces") {
    return {
      ...state,
      panel: state.workspaceBack,
      pendingProjectId: state.workspaceBack === "projects" ? state.pendingProjectId : null,
    };
  }
  if (state.panel === "projects") {
    return { ...state, panel: "sessions", pendingProjectId: null };
  }
  return state;
}

function cleanId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function matchesQuery(query: string, title: string, id: string): boolean {
  if (!query) return true;
  return title.toLowerCase().includes(query) || id.toLowerCase().includes(query);
}

/**
 * Session search covers the display title, the raw title, and the full or short agent id, so two
 * sessions with the same title or a short id prefix never hide the intended match.
 */
function matchesSessionQuery(
  query: string,
  input: { id: string; title: string; displayTitle: string },
): boolean {
  if (!query) return true;
  const title = input.title.toLowerCase();
  const displayTitle = input.displayTitle.toLowerCase();
  const id = input.id.toLowerCase();
  return (
    title.includes(query) ||
    displayTitle.includes(query) ||
    id.includes(query) ||
    id.slice(0, 8).includes(query)
  );
}

function byTitle(
  left: { title: string; id: string },
  right: { title: string; id: string },
): number {
  return compareNames(left.title, right.title) || left.id.localeCompare(right.id);
}

function isVisibleWorkspace(
  workspace: MentionWorkspaceInput,
  currentWorkspaceId: string | null,
): boolean {
  if (workspace.id === currentWorkspaceId) return true;
  return workspace.background !== true && workspace.archiving !== true;
}

/**
 * Sessions the daemon can reference: same workspace, visible, unarchived, and not a child.
 * The caller excludes the open session and attachments already chosen.
 */
export function isReferenceableMentionSession(
  session: MentionSessionInput,
  workspaceId: string,
): boolean {
  return (
    session.workspaceId === workspaceId &&
    session.archived !== true &&
    session.background !== true &&
    session.internal !== true &&
    !session.parentAgentId
  );
}

export function buildSessionMentionLists(input: {
  projects: readonly MentionProjectInput[];
  workspaces: readonly MentionWorkspaceInput[];
  sessions: readonly MentionSessionInput[];
  currentProjectId: string | null;
  currentWorkspaceId: string | null;
  scopeProjectId: string | null;
  scopeWorkspaceId: string | null;
  pendingProjectId: string | null;
  excludeSessionIds: ReadonlySet<string>;
  query: string;
}): SessionMentionLists {
  const query = input.query.trim().toLowerCase();
  const currentProjectId = cleanId(input.currentProjectId);
  const currentWorkspaceId = cleanId(input.currentWorkspaceId);
  const projectId = cleanId(input.scopeProjectId) ?? currentProjectId;
  const workspaceId = cleanId(input.scopeWorkspaceId) ?? currentWorkspaceId;
  const pendingProjectId = cleanId(input.pendingProjectId);

  const projects = input.projects
    .map((project) => ({
      id: project.id,
      title: project.title,
      current: project.id === currentProjectId,
    }))
    .filter((project) => matchesQuery(query, project.title, project.id))
    .sort(byTitle);

  const workspaces = input.workspaces
    .filter(
      (workspace) =>
        workspace.projectId === pendingProjectId &&
        isVisibleWorkspace(workspace, currentWorkspaceId),
    )
    .map((workspace) => ({
      id: workspace.id,
      title: workspace.title,
      current: workspace.id === currentWorkspaceId,
    }))
    .filter((workspace) => matchesQuery(query, workspace.title, workspace.id))
    .sort(byTitle);

  const candidates =
    workspaceId === null
      ? []
      : input.sessions
          .filter(
            (session) =>
              isReferenceableMentionSession(session, workspaceId) &&
              !input.excludeSessionIds.has(session.id),
          )
          .map((session) => ({
            id: session.id,
            title: session.title?.trim() || session.id.slice(0, 8),
            rawTitle: session.title?.trim() ?? "",
            lastUserMessageAt: session.lastUserMessageAt ?? null,
          }));
  const titleCounts = new Map<string, number>();
  for (const { title } of candidates) {
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const sessions = candidates
    .filter(({ id, rawTitle, title }) =>
      matchesSessionQuery(query, { id, title: rawTitle, displayTitle: title }),
    )
    .sort((left, right) => {
      const leftAt = left.lastUserMessageAt ?? Number.NEGATIVE_INFINITY;
      const rightAt = right.lastUserMessageAt ?? Number.NEGATIVE_INFINITY;
      if (leftAt !== rightAt) return rightAt - leftAt;
      return byTitle(left, right);
    })
    .map(({ id, title }) =>
      (titleCounts.get(title) ?? 0) > 1
        ? { id, title, description: id.slice(0, 8) }
        : { id, title },
    );

  const namedProject = input.projects.find((project) => project.id === projectId);
  const namedWorkspace = input.workspaces.find((workspace) => workspace.id === workspaceId);
  const pendingProject = input.projects.find((project) => project.id === pendingProjectId);

  return {
    projectId,
    workspaceId,
    projectTitle: namedProject?.title ?? projectId ?? "",
    workspaceTitle: namedWorkspace?.title ?? workspaceId ?? "",
    pendingProjectTitle: pendingProject?.title ?? pendingProjectId ?? "",
    projects,
    workspaces,
    sessions,
  };
}

/** Old drafts omit the source and resolve against the composer workspace. */
export function sessionReferenceWorkspaceId(
  sourceWorkspaceId: string | null | undefined,
  currentWorkspaceId: string,
): string {
  return cleanId(sourceWorkspaceId) ?? currentWorkspaceId;
}

export function sessionReferenceDestination(input: {
  sourceWorkspaceId?: string | null;
  currentWorkspaceId?: string | null;
}): { workspaceId: string; sameWorkspace: boolean } | null {
  const currentWorkspaceId = cleanId(input.currentWorkspaceId);
  const workspaceId = cleanId(input.sourceWorkspaceId) ?? currentWorkspaceId;
  if (!workspaceId) return null;
  return { workspaceId, sameWorkspace: workspaceId === currentWorkspaceId };
}

/**
 * Session rows are newest-first. The menu uses this position so the highlight and the
 * first screen start at that first row instead of the row nearest the composer.
 * File and slash menus keep the composer-end position.
 */
export function sessionMentionOptionsPosition(): "below-input" {
  return "below-input";
}

export function sessionReferenceSubtitle(input: {
  agentId: string;
  sourceWorkspaceId?: string | null;
  currentWorkspaceId?: string | null;
  projectTitle?: string | null;
  workspaceTitle?: string | null;
}): string {
  const destination = sessionReferenceDestination(input);
  const projectTitle = input.projectTitle?.trim();
  const workspaceTitle = input.workspaceTitle?.trim();
  if (destination && !destination.sameWorkspace && projectTitle && workspaceTitle) {
    return `${projectTitle} / ${workspaceTitle}`;
  }
  return input.agentId.slice(0, 8);
}
