import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import equal from "fast-deep-equal";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AutocompleteOption, AutocompleteStatus } from "@/components/ui/autocomplete";
import { findHighlightRanges } from "@/components/ui/highlighted-text-segments";
import {
  useAutocompleteCommands,
  type AgentSlashCommand,
  type DraftCommandConfig,
  type DraftCommandTarget,
} from "@/agent-commands";
import { orderAutocompleteOptions } from "@/components/ui/autocomplete-utils";
import { useAutocomplete } from "./use-autocomplete";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import {
  backSessionMentionPicker,
  buildSessionMentionLists,
  initialSessionMentionPicker,
  openSessionMentionProjects,
  openSessionMentionWorkspaces,
  selectSessionMentionProject,
  selectSessionMentionWorkspace,
  sessionMentionOptionsPosition,
  type MentionProjectInput,
  type MentionSessionInput,
  type MentionWorkspaceInput,
  type SessionMentionPanel,
} from "@/composer/session-mention";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { pluginDisplayName, usePluginList } from "@/plugins/plugin-list";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import type { ClientSlashCommand } from "@/client-slash-commands";
import type { PluginClientSlashCommand } from "@/plugins/client-slash-commands";
import { useHostFeature } from "@/runtime/host-features";
import {
  availableCommandsOf,
  promptCommandsOf,
  type AvailableCommand,
} from "@/composer/available-commands";
import {
  filterAndRankCommandAutocompleteEntries,
  findActiveSlashCommand,
  type SlashCommandRange,
} from "@/utils/agent-command-autocomplete";
import { findActiveFileMention, type FileMentionRange } from "@/utils/file-mention-autocomplete";
import {
  createPromptTokenizer,
  formatFileMention,
  insertPickedToken,
  NO_PROMPT_COMMANDS,
  type PromptCommands,
} from "@/composer/prompt-tokens";
import type { PromptSelection, PromptTokenizer } from "@/rich-text";

interface UseAgentAutocompleteInput {
  userInput: string;
  cursorIndex: number;
  setUserInput: (nextValue: string, selection?: PromptSelection) => void;
  serverId: string;
  agentId: string;
  workspaceId?: string | null;
  referencedAgentIds?: readonly string[];
  onSelectSession?: (id: string, title: string, workspaceId: string) => void;
  draft?: DraftCommandTarget;
  onAutocompleteApplied?: () => void;
  onClientSlashCommand?: (command: ClientSlashCommand) => void;
  canExecuteClientSlashCommand?: boolean;
  pluginClientSlashCommands?: readonly PluginClientSlashCommand[];
}

interface AgentAutocompleteKeyPressEvent {
  key: string;
  preventDefault: () => void;
  input: AgentAutocompleteInputSnapshot;
}

interface AgentAutocompleteInputSnapshot {
  text: string;
  selection: { start: number; end: number };
}

type AgentAutocompleteOption =
  | (AutocompleteOption & { type: "client_command"; command: ClientSlashCommand })
  | (AutocompleteOption & {
      type: "plugin_command";
      command: PluginClientSlashCommand;
    })
  | (AutocompleteOption & { type: "provider_command" })
  | (AutocompleteOption & {
      type: "workspace_session";
      agentId: string;
      workspaceId: string;
    })
  | (AutocompleteOption & { type: "mention_project"; projectId: string })
  | (AutocompleteOption & {
      type: "mention_workspace";
      projectId: string | null;
      workspaceId: string;
    })
  | (AutocompleteOption & {
      type: "workspace_entry";
      entryPath: string;
      mention: FileMentionRange;
    });

interface AgentAutocompleteResult {
  isVisible: boolean;
  options: AutocompleteOption[];
  selectedIndex: number;
  /** Shown in place of options; set exactly when `options` is empty. */
  status: AutocompleteStatus | null;
  onSelectOption: (option: AutocompleteOption, input?: AgentAutocompleteInputSnapshot) => void;
  onKeyPress: (event: AgentAutocompleteKeyPressEvent) => boolean;
  mentionSource?: "sessions" | "files";
  setMentionSource: (source: "sessions" | "files") => void;
  onCloseMention?: () => void;
  mentionScope?: {
    panel: SessionMentionPanel;
    projectTitle: string;
    workspaceTitle: string;
    pendingProjectTitle: string;
    query: string;
    onQueryChange: (query: string) => void;
    onOpenProjects: () => void;
    onOpenWorkspaces: () => void;
    onBack: () => void;
  };
}

interface AgentAutocompleteSnapshot {
  text: string;
  slashCommand: SlashCommandRange | null;
  fileMention: FileMentionRange | null;
}

function resolveAgentAutocompleteSnapshot(input: {
  input?: AgentAutocompleteInputSnapshot;
  userInput: string;
  cursorIndex: number;
  activeSlashCommand: SlashCommandRange | null;
  activeFileMention: FileMentionRange | null;
}): AgentAutocompleteSnapshot {
  if (!input.input) {
    return {
      text: input.userInput,
      slashCommand: input.activeSlashCommand,
      fileMention: input.activeFileMention,
    };
  }

  const text = input.input.text;
  const cursorIndex = input.input.selection.start;
  return {
    text,
    slashCommand: findActiveSlashCommand({ text, cursorIndex }),
    fileMention: findActiveFileMention({ text, cursorIndex }),
  };
}

function isSameSlashCommand(a: SlashCommandRange | null, b: SlashCommandRange | null): boolean {
  return a?.start === b?.start && a?.query === b?.query;
}

interface DirectorySuggestionEntry {
  path: string;
  kind: "file" | "directory";
}

function resolveDraftQueryConfig(draft?: DraftCommandTarget): DraftCommandConfig | undefined {
  if (draft?.status !== "ready") {
    return undefined;
  }

  const draftConfig = draft.config;
  const cwd = draftConfig.cwd.trim();
  const modeId = draftConfig.modeId?.trim() ?? "";
  const model = draftConfig.model?.trim() ?? "";
  const thinkingOptionId = draftConfig.thinkingOptionId?.trim() ?? "";
  const providerOptions = draftConfig.providerOptions;
  return {
    provider: draftConfig.provider,
    cwd,
    ...(modeId ? { modeId } : {}),
    ...(model ? { model } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(providerOptions && Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
  };
}

function mapDirectorySuggestionsToEntries(payload: {
  entries?: Array<{ path: string; kind: string }>;
  directories?: string[];
}): DirectorySuggestionEntry[] {
  if (Array.isArray(payload.entries) && payload.entries.length > 0) {
    return payload.entries.flatMap((entry) => {
      if (
        !entry ||
        typeof entry.path !== "string" ||
        (entry.kind !== "file" && entry.kind !== "directory")
      ) {
        return [];
      }
      return [{ path: entry.path, kind: entry.kind }];
    });
  }

  return (payload.directories ?? []).map((path) => ({
    path,
    kind: "directory" as const,
  }));
}

const CLIENT_COMMAND_ICONS = {
  "archive-agent": "archive",
  "replace-agent-with-draft": "new-draft",
} as const satisfies Record<ClientSlashCommand["kind"], AutocompleteOption["icon"]>;

interface CommandOptionContext {
  query: string;
  pluginNames: ReadonlyMap<string, string>;
  t: TFunction;
}

function mapCommandToOption(
  entry: AvailableCommand,
  context: CommandOptionContext,
): AgentAutocompleteOption {
  const command = entry.command;
  const base = {
    id: command.name,
    label: `/${command.name}`,
    // The label carries a leading slash the query does not.
    labelMatches: findHighlightRanges(context.query, command.name).map((range) => ({
      start: range.start + 1,
      length: range.length,
    })),
    argumentHint: command.argumentHint || undefined,
  };
  if (entry.source === "client") {
    return {
      ...base,
      type: "client_command",
      command: entry.command,
      icon: CLIENT_COMMAND_ICONS[entry.command.kind],
      description: context.t(entry.command.descriptionKey),
      tag: "Paseo",
    };
  }
  if (entry.source === "plugin") {
    return {
      ...base,
      type: "plugin_command",
      command: entry.command,
      icon: "plugin",
      description: entry.command.description,
      tag: context.pluginNames.get(entry.command.pluginId) ?? entry.command.pluginId,
    };
  }
  const isSkill = entry.command.kind === "skill";
  return {
    ...base,
    type: "provider_command",
    icon: isSkill ? "skill" : "command",
    description: entry.command.description,
    tag: isSkill ? context.t("agentAutocomplete.skillTag") : undefined,
  };
}

type AutocompleteMode = "command" | "file" | null;

interface BuildAutocompleteOptionsInput {
  mode: AutocompleteMode;
  commands: AgentSlashCommand[];
  pluginCommands: readonly PluginClientSlashCommand[];
  pluginNames: ReadonlyMap<string, string>;
  isDraftContext: boolean;
  commandFilterQuery: string;
  activeSlashCommand: SlashCommandRange | null;
  activeFileMention: FileMentionRange | null;
  fileSuggestions: DirectorySuggestionEntry[];
  t: TFunction;
}

function buildAutocompleteOptions(input: BuildAutocompleteOptionsInput): AgentAutocompleteOption[] {
  if (input.mode === "command") {
    const available = availableCommandsOf({
      commands: input.commands,
      pluginCommands: input.pluginCommands,
      isDraftContext: input.isDraftContext,
      onPluginCollision(command, winner) {
        console.warn(
          `[Plugins] Client slash command /${command.name} from ${command.pluginId} ignored; ${winner} command wins`,
        );
      },
    });
    const availableCommands: AvailableCommand[] =
      input.activeSlashCommand?.position === "inline" ? available.inline : available.atStart;
    const matches = filterAndRankCommandAutocompleteEntries(
      availableCommands,
      input.commandFilterQuery,
    );
    const context = {
      query: input.commandFilterQuery,
      pluginNames: input.pluginNames,
      t: input.t,
    };
    return orderAutocompleteOptions(matches).map((entry) => mapCommandToOption(entry, context));
  }

  const activeFileMention = input.activeFileMention;
  if (input.mode === "file" && activeFileMention) {
    const orderedEntries = orderAutocompleteOptions(input.fileSuggestions);
    return orderedEntries.map((entry) => ({
      type: "workspace_entry" as const,
      id: `${entry.kind}:${entry.path}`,
      label: entry.path,
      icon: entry.kind,
      entryPath: entry.path,
      mention: activeFileMention,
    }));
  }

  return [];
}

function resolveAutocompleteMode(args: {
  showFileAutocomplete: boolean;
  showCommandAutocomplete: boolean;
}): AutocompleteMode {
  if (args.showFileAutocomplete) {
    return "file";
  }
  if (args.showCommandAutocomplete) {
    return "command";
  }
  return null;
}

function resolveAutocompleteIsVisible(args: {
  mode: AutocompleteMode;
  canLoadCommands: boolean;
  serverId: string;
  autocompleteCwd: string;
}): boolean {
  if (args.mode === "command") {
    return args.canLoadCommands;
  }
  if (args.mode === "file") {
    return Boolean(args.serverId) && args.autocompleteCwd.length > 0;
  }
  return false;
}

function resolveCanLoadCommands(args: {
  serverId: string;
  agentId: string;
  isDraftContext: boolean;
}): boolean {
  if (!args.serverId) {
    return false;
  }
  return Boolean(args.agentId) || args.isDraftContext;
}

type CommandsState = "ready" | "loading" | "error";

function resolveCommandsState(input: {
  canListCommands: boolean;
  isLoading: boolean;
  isError: boolean;
}): CommandsState {
  if (!input.canListCommands) return "ready";
  if (input.isError) return "error";
  if (input.isLoading) return "loading";
  return "ready";
}

interface AutocompleteMenu {
  options: AgentAutocompleteOption[];
  status: AutocompleteStatus | null;
}

/**
 * One state for the open menu, so options and a loading or error row cannot both claim it:
 * while a status row shows there are no options for Enter or Tab to pick.
 */
function resolveCommandMenu(input: {
  commandsState: CommandsState;
  options: () => AgentAutocompleteOption[];
  providerLabel: string | null;
  error: Error | null;
  onRetry: () => void;
  emptyText: string;
  t: TFunction;
}): AutocompleteMenu {
  const { t } = input;
  if (input.commandsState === "loading") {
    const message = input.providerLabel
      ? t("agentAutocomplete.loadingProviderCommands", { provider: input.providerLabel })
      : t("agentAutocomplete.loadingCommands");
    return { options: [], status: { kind: "loading", message } };
  }
  if (input.commandsState === "error") {
    const title = input.providerLabel
      ? t("agentAutocomplete.providerCommandsFailed", { provider: input.providerLabel })
      : t("agentAutocomplete.commandsFailed");
    return {
      options: [],
      status: { kind: "error", title, reason: input.error?.message, onRetry: input.onRetry },
    };
  }
  return withEmptyStatus(input.options(), input.emptyText);
}

function resolveFileMenu(input: {
  options: () => AgentAutocompleteOption[];
  isPending: boolean;
  isLoading: boolean;
  error: unknown;
  t: TFunction;
}): AutocompleteMenu {
  const options = input.options();
  if (input.isPending || (input.isLoading && options.length === 0)) {
    return {
      options: [],
      status: { kind: "loading", message: input.t("agentAutocomplete.searchingWorkspace") },
    };
  }
  if (input.error instanceof Error) {
    return {
      options: [],
      status: {
        kind: "error",
        title: input.t("agentAutocomplete.filesFailed"),
        reason: input.error.message,
      },
    };
  }
  return withEmptyStatus(options, input.t("agentAutocomplete.noFiles"));
}

function withEmptyStatus(options: AgentAutocompleteOption[], emptyText: string): AutocompleteMenu {
  return options.length > 0
    ? { options, status: null }
    : { options, status: { kind: "empty", message: emptyText } };
}

/** How long a command menu waits for commands before it opens on a loading row. */
const COMMANDS_LOADING_REVEAL_MS = 300;

/**
 * Whether the open command menu has waited long enough to show a loading row. Commands that
 * arrive sooner paint the list as the first frame; once the wait is over, loading (a retry)
 * shows at once so the open menu never closes on itself.
 */
function useLoadingRevealed(isMenuOpen: boolean): boolean {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!isMenuOpen) {
      setRevealed(false);
      return undefined;
    }
    const timer = setTimeout(() => setRevealed(true), COMMANDS_LOADING_REVEAL_MS);
    return () => clearTimeout(timer);
  }, [isMenuOpen]);
  return revealed;
}

/** The names command rows and status rows show: the provider's label and each plugin's name. */
function useCommandSourceNames(input: {
  serverId: string;
  agentId: string;
  draftConfig: DraftCommandConfig | undefined;
  cwd: string;
  isCommandMenuOpen: boolean;
  commandsState: CommandsState;
  pluginCommandCount: number;
}): { providerLabel: string | null; pluginNames: ReadonlyMap<string, string> } {
  const agentProvider = useSessionStore(
    (state) => state.sessions[input.serverId]?.agents?.get(input.agentId)?.provider,
  );
  const provider = input.draftConfig?.provider ?? agentProvider;
  // Only a loading or error row names the provider; only plugin rows need plugin names.
  const { entries: providerEntries } = useProvidersSnapshot(input.serverId, {
    cwd: input.cwd,
    enabled: input.isCommandMenuOpen && input.commandsState !== "ready",
  });
  const pluginList = usePluginList(input.serverId, {
    enabled: input.isCommandMenuOpen && input.pluginCommandCount > 0,
  });
  const pluginNames = useMemo(
    () => new Map((pluginList.data ?? []).map((plugin) => [plugin.id, pluginDisplayName(plugin)])),
    [pluginList.data],
  );
  return {
    providerLabel: provider ? resolveProviderLabel(provider, providerEntries) : null,
    pluginNames,
  };
}

// A draft's agentId is a draft key the daemon does not know, so a draft lists
// commands by its config only, and not at all until that config is complete.
function resolveDraftCommandContext(draft: DraftCommandTarget | undefined) {
  const queryDraftConfig = resolveDraftQueryConfig(draft);
  const isDraftContext = draft !== undefined;
  return {
    isDraftContext,
    queryDraftConfig,
    canListCommands: !isDraftContext || queryDraftConfig !== undefined,
  };
}

function resolveCommandsEmptyText(args: {
  draft: DraftCommandTarget | undefined;
  t: TFunction;
}): string {
  if (args.draft?.status === "needs-project") {
    return args.t("agentAutocomplete.chooseProjectForCommands");
  }
  if (args.draft?.status === "needs-provider") {
    return args.t("agentAutocomplete.chooseModelForCommands");
  }
  return args.t("agentAutocomplete.noCommands");
}

interface MentionDirectory {
  projects: MentionProjectInput[];
  workspaces: MentionWorkspaceInput[];
  sessions: MentionSessionInput[];
  currentProjectId: string | null;
}

const EMPTY_MENTION_DIRECTORY: MentionDirectory = {
  projects: [],
  workspaces: [],
  sessions: [],
  currentProjectId: null,
};

/**
 * One host's projects, workspaces, and sessions. Only `session.agents` (the authoritative
 * directory replica) is a candidate source; `agentDetails` holds fetched-by-id history for open
 * panes and must never leak into the mention list.
 */
export function readMentionDirectory(
  session: SessionState | undefined,
  currentWorkspaceId: string | null | undefined,
): MentionDirectory {
  if (!session) return EMPTY_MENTION_DIRECTORY;
  const workspaceId = currentWorkspaceId?.trim() || null;
  return {
    currentProjectId: workspaceId ? (session.workspaces.get(workspaceId)?.projectId ?? null) : null,
    projects: [...session.projects.values()].map((project) => ({
      id: project.projectId,
      title: project.projectCustomName?.trim() || project.projectDisplayName,
    })),
    workspaces: [...session.workspaces.values()].map((workspace) => ({
      id: workspace.id,
      projectId: workspace.projectId,
      title: workspace.title?.trim() || workspace.name,
      background: workspace.background === true,
      archiving: Boolean(workspace.archivingAt),
    })),
    sessions: [...session.agents.values()].map((agent) => ({
      id: agent.id,
      title: agent.title,
      workspaceId: agent.workspaceId,
      archived: Boolean(agent.archivedAt),
      background: agent.background === true,
      // The daemon already omits internal agents from the directory; keep the guard explicit.
      internal: (agent as unknown as { internal?: unknown }).internal === true,
      parentAgentId: getParentAgentIdFromLabels(agent.labels) ?? agent.parentAgentId,
      lastUserMessageAt: agent.lastUserMessageAt?.getTime() ?? null,
    })),
  };
}

function sessionMentionEmptyMessage(panel: SessionMentionPanel, t: TFunction): string {
  if (panel === "projects") return t("workspace.sessionOrganization.noProjects");
  if (panel === "workspaces") return t("workspace.sessionOrganization.noWorkspaces");
  return t("workspace.sessionOrganization.noSessions");
}

function useWorkspaceMentionOptions(
  input: UseAgentAutocompleteInput,
  fileFilterQuery: string,
  showFileAutocomplete: boolean,
  t: TFunction,
) {
  const { serverId, agentId, workspaceId, referencedAgentIds, onSelectSession } = input;
  const supportsReferences = useHostFeature(serverId, "workspaceSessionReferences");
  const [explicitMentionSource, setExplicitMentionSource] = useState<"sessions" | "files">();
  const [picker, setPicker] = useState(initialSessionMentionPicker);
  const [menuOpen, setMenuOpen] = useState(showFileAutocomplete);
  const [scopeSearch, setScopeSearch] = useState<{ inlineQuery: string; query: string } | null>(
    null,
  );
  // Each open starts at the composer's project and workspace. Closing forgets the last browse.
  if (menuOpen !== showFileAutocomplete) {
    setMenuOpen(showFileAutocomplete);
    setPicker(initialSessionMentionPicker());
    setScopeSearch(null);
    if (!showFileAutocomplete) setExplicitMentionSource(undefined);
  }
  const searchQuery =
    scopeSearch?.inlineQuery === fileFilterQuery ? scopeSearch.query : fileFilterQuery;
  const setSearchQuery = useCallback(
    (query: string) => setScopeSearch({ inlineQuery: fileFilterQuery, query }),
    [fileFilterQuery],
  );
  const directory = useStoreWithEqualityFn(
    useSessionStore,
    (state) =>
      menuOpen && supportsReferences
        ? readMentionDirectory(state.sessions[serverId], workspaceId)
        : EMPTY_MENTION_DIRECTORY,
    equal,
  );
  const excludeSessionIds = useMemo(() => {
    const ids = new Set(referencedAgentIds ?? []);
    if (agentId) ids.add(agentId);
    return ids;
  }, [agentId, referencedAgentIds]);
  const lists = useMemo(
    () =>
      buildSessionMentionLists({
        projects: directory.projects,
        workspaces: directory.workspaces,
        sessions: directory.sessions,
        currentProjectId: directory.currentProjectId,
        currentWorkspaceId: workspaceId ?? null,
        scopeProjectId: picker.projectId,
        scopeWorkspaceId: picker.workspaceId,
        pendingProjectId: picker.pendingProjectId,
        excludeSessionIds,
        query: searchQuery,
      }),
    [directory, excludeSessionIds, picker, searchQuery, workspaceId],
  );
  const scopeOptions = useMemo((): AgentAutocompleteOption[] => {
    if (!onSelectSession || !showFileAutocomplete) return [];
    if (picker.panel === "projects") {
      return lists.projects.map((project) => ({
        type: "mention_project" as const,
        id: `project:${project.id}`,
        projectId: project.id,
        label: project.title,
        description: project.current
          ? t("workspace.sessionOrganization.currentProject")
          : project.id.slice(0, 8),
        icon: "directory" as const,
      }));
    }
    if (picker.panel === "workspaces") {
      const projectId = picker.pendingProjectId;
      return lists.workspaces.map((workspace) => ({
        type: "mention_workspace" as const,
        id: `workspace:${workspace.id}`,
        projectId,
        workspaceId: workspace.id,
        label: workspace.title,
        description: workspace.current
          ? t("workspace.sessionOrganization.currentWorkspace")
          : workspace.id.slice(0, 8),
        icon: "directory" as const,
      }));
    }
    if (!lists.workspaceId) return [];
    const sourceWorkspaceId = lists.workspaceId;
    return lists.sessions.map((item) => ({
      type: "workspace_session" as const,
      id: `session:${item.id}`,
      agentId: item.id,
      workspaceId: sourceWorkspaceId,
      label: item.title,
      description: item.description,
      icon: "session" as const,
    }));
  }, [lists, onSelectSession, picker.panel, picker.pendingProjectId, showFileAutocomplete, t]);
  const emptyMessage = sessionMentionEmptyMessage(picker.panel, t);
  const canReference =
    supportsReferences && Boolean(workspaceId && onSelectSession) && showFileAutocomplete;
  const showSessions =
    !fileFilterQuery ||
    scopeSearch !== null ||
    picker.panel !== "sessions" ||
    lists.sessions.length > 0;
  const mentionSource = canReference
    ? (explicitMentionSource ?? (showSessions ? "sessions" : "files"))
    : undefined;
  const setMentionSource = useCallback((source: "sessions" | "files") => {
    setExplicitMentionSource(source);
    setPicker((current) =>
      current.panel === "sessions"
        ? current
        : { ...current, panel: "sessions", pendingProjectId: null },
    );
  }, []);
  const openProjects = useCallback(() => {
    setPicker((current) => openSessionMentionProjects(current));
    setSearchQuery("");
  }, [setSearchQuery]);
  const openWorkspaces = useCallback(() => {
    setPicker((current) => openSessionMentionWorkspaces(current, lists.projectId));
    setSearchQuery("");
  }, [lists.projectId, setSearchQuery]);
  const chooseProject = useCallback(
    (projectId: string) => {
      setPicker((current) => selectSessionMentionProject(current, projectId));
      setSearchQuery("");
    },
    [setSearchQuery],
  );
  const chooseWorkspace = useCallback(
    (projectId: string | null, nextWorkspaceId: string) => {
      setPicker((current) => selectSessionMentionWorkspace(current, projectId, nextWorkspaceId));
      setSearchQuery("");
    },
    [setSearchQuery],
  );
  const goBack = useCallback(() => {
    const next = backSessionMentionPicker(picker);
    if (next === picker) return false;
    setPicker(next);
    setSearchQuery("");
    return true;
  }, [picker, setSearchQuery]);
  const mentionScope = useMemo(
    () =>
      mentionSource === "sessions"
        ? {
            panel: picker.panel,
            projectTitle: lists.projectTitle,
            workspaceTitle: lists.workspaceTitle,
            pendingProjectTitle: lists.pendingProjectTitle,
            query: searchQuery,
            onQueryChange: setSearchQuery,
            onOpenProjects: openProjects,
            onOpenWorkspaces: openWorkspaces,
            onBack: () => {
              goBack();
            },
          }
        : undefined,
    [
      goBack,
      lists.pendingProjectTitle,
      lists.projectTitle,
      lists.workspaceTitle,
      mentionSource,
      openProjects,
      openWorkspaces,
      picker.panel,
      searchQuery,
      setSearchQuery,
    ],
  );
  const scopeKey = `${picker.panel}:${lists.projectId ?? ""}:${lists.workspaceId ?? ""}`;
  return {
    mentionSource,
    scopeOptions,
    emptyMessage,
    mentionScope,
    setMentionSource,
    chooseProject,
    chooseWorkspace,
    goBack,
    panel: picker.panel,
    scopeKey,
  };
}

function applyFileMentionSelection(args: {
  selected: AgentAutocompleteOption;
  text: string;
  mention: FileMentionRange;
  setUserInput: (nextValue: string, selection?: PromptSelection) => void;
  onAutocompleteApplied?: () => void;
  onSelectSession?: (id: string, title: string, workspaceId: string) => void;
  chooseProject: (projectId: string) => void;
  chooseWorkspace: (projectId: string | null, workspaceId: string) => void;
}): void {
  const { selected, mention } = args;
  if (selected.type === "mention_project") {
    args.chooseProject(selected.projectId);
    args.onAutocompleteApplied?.();
    return;
  }
  if (selected.type === "mention_workspace") {
    args.chooseWorkspace(selected.projectId, selected.workspaceId);
    args.onAutocompleteApplied?.();
    return;
  }
  if (selected.type === "workspace_session") {
    const { start, end } = mention;
    args.setUserInput(args.text.slice(0, start) + args.text.slice(end));
    args.onSelectSession?.(selected.agentId, selected.label, selected.workspaceId);
    args.onAutocompleteApplied?.();
    return;
  }
  if (selected.type !== "workspace_entry") return;
  const next = insertPickedToken({
    text: args.text,
    range: mention,
    token: formatFileMention(selected.entryPath),
  });
  args.setUserInput(next.text, next.selection);
  args.onAutocompleteApplied?.();
}

function resolveAutocompleteEscape(args: {
  mode: AutocompleteMode;
  mentionSource?: "sessions" | "files";
  panel: SessionMentionPanel;
  commandAtStart: boolean;
  goBack: () => boolean;
  closeMention: () => void;
  clearCommand: () => void;
}): (() => void) | undefined {
  if (args.mode === "file" && args.mentionSource) {
    return args.mentionSource === "sessions" && args.panel !== "sessions"
      ? args.goBack
      : args.closeMention;
  }
  if (args.mode === "command" && args.commandAtStart) return args.clearCommand;
  return undefined;
}

function useFileMentionVisibility(mention: FileMentionRange | null, onDismiss?: () => void) {
  const start = mention?.start ?? null;
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  if (dismissedStart !== null && dismissedStart !== start) setDismissedStart(null);
  const dismiss = useCallback(() => {
    setDismissedStart(start);
    onDismiss?.();
  }, [onDismiss, start]);
  return { visible: start !== null && start !== dismissedStart, dismiss };
}

interface CommandCatalogInput {
  serverId: string;
  agentId: string;
  draft: DraftCommandTarget | undefined;
  /** Whether the caller needs the list now. A caller that cannot ask for it keeps the query off. */
  load: boolean;
}

/**
 * The agent's commands, for the menu and for the pills. Who may list commands, and for which
 * agent or draft, is decided here once; each caller decides only when it needs the list.
 */
function useCommandCatalog(input: CommandCatalogInput) {
  const { serverId, agentId, draft, load } = input;
  const { isDraftContext, queryDraftConfig, canListCommands } = useMemo(
    () => resolveDraftCommandContext(draft),
    [draft],
  );
  const canLoadCommands = resolveCanLoadCommands({ serverId, agentId, isDraftContext });
  const commandsQuery = useAutocompleteCommands({
    serverId,
    agentId,
    enabled: load && canLoadCommands && canListCommands,
    draftConfig: queryDraftConfig,
  });
  return { isDraftContext, queryDraftConfig, canListCommands, canLoadCommands, commandsQuery };
}

export function useAgentAutocomplete(input: UseAgentAutocompleteInput): AgentAutocompleteResult {
  const { t } = useTranslation();
  const {
    userInput,
    cursorIndex,
    setUserInput,
    serverId,
    agentId,
    onSelectSession,
    draft,
    onAutocompleteApplied,
    onClientSlashCommand,
    canExecuteClientSlashCommand,
    pluginClientSlashCommands = [],
  } = input;
  const activeSlashCommand = useMemo(
    () => findActiveSlashCommand({ text: userInput, cursorIndex }),
    [cursorIndex, userInput],
  );
  const showCommandAutocomplete = activeSlashCommand !== null;
  const commandFilterQuery = activeSlashCommand?.query ?? "";
  const activeFileMention = useMemo(
    () => findActiveFileMention({ text: userInput, cursorIndex }),
    [cursorIndex, userInput],
  );
  const { visible: showFileAutocomplete, dismiss: onCloseMention } = useFileMentionVisibility(
    activeFileMention,
    onAutocompleteApplied,
  );
  const fileFilterQuery = activeFileMention?.query ?? "";
  const {
    mentionSource,
    scopeOptions,
    emptyMessage,
    mentionScope,
    setMentionSource,
    chooseProject,
    chooseWorkspace,
    goBack,
    panel,
    scopeKey,
  } = useWorkspaceMentionOptions(input, fileFilterQuery, showFileAutocomplete, t);
  const [debouncedFileFilterQuery, setDebouncedFileFilterQuery] = useState(fileFilterQuery);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedFileFilterQuery(fileFilterQuery), 180);
    return () => clearTimeout(timer);
  }, [fileFilterQuery]);

  const mode = resolveAutocompleteMode({ showFileAutocomplete, showCommandAutocomplete });
  const { isDraftContext, queryDraftConfig, canListCommands, canLoadCommands, commandsQuery } =
    useCommandCatalog({ serverId, agentId, draft, load: mode === "command" });

  const agentCwd = useSessionStore(
    (state) => state.sessions[serverId]?.agents?.get(agentId)?.cwd ?? "",
  );
  const autocompleteCwd = useMemo(() => {
    if (isDraftContext) {
      return queryDraftConfig?.cwd ?? "";
    }
    return agentCwd.trim();
  }, [agentCwd, isDraftContext, queryDraftConfig]);

  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);

  const canShowAutocomplete = resolveAutocompleteIsVisible({
    mode,
    canLoadCommands,
    serverId,
    autocompleteCwd,
  });

  const commandsState = resolveCommandsState({
    canListCommands,
    isLoading: commandsQuery.isLoading,
    isError: commandsQuery.isError,
  });
  const isCommandMenuOpen = mode === "command" && canShowAutocomplete;
  const isLoadingRevealed = useLoadingRevealed(isCommandMenuOpen);
  const isVisible =
    canShowAutocomplete &&
    !(isCommandMenuOpen && commandsState === "loading" && !isLoadingRevealed);
  const { providerLabel, pluginNames } = useCommandSourceNames({
    serverId,
    agentId,
    draftConfig: queryDraftConfig,
    cwd: autocompleteCwd,
    isCommandMenuOpen,
    commandsState,
    pluginCommandCount: pluginClientSlashCommands.length,
  });

  const fileSuggestionsQuery = useQuery({
    queryKey: [
      "directorySuggestions",
      serverId,
      autocompleteCwd,
      debouncedFileFilterQuery,
      true,
      true,
    ],
    queryFn: async (): Promise<DirectorySuggestionEntry[]> => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const response = await client.getDirectorySuggestions({
        cwd: autocompleteCwd,
        query: debouncedFileFilterQuery,
        limit: 50,
        includeFiles: true,
        includeDirectories: true,
      });
      if (response.error) {
        throw new Error(response.error);
      }
      return mapDirectorySuggestionsToEntries(response);
    },
    enabled:
      mode === "file" &&
      Boolean(serverId) &&
      autocompleteCwd.length > 0 &&
      Boolean(client) &&
      isConnected,
    retry: false,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });

  const commandsEmptyText = resolveCommandsEmptyText({ draft, t });
  const retryCommandsQuery = commandsQuery.retry;
  const retryCommands = useCallback(() => {
    retryCommandsQuery();
    // Pressing Retry takes focus on web; hand it back so the user keeps typing the command.
    onAutocompleteApplied?.();
  }, [onAutocompleteApplied, retryCommandsQuery]);
  const { options, status } = useMemo<AutocompleteMenu>(() => {
    if (!isVisible) return { options: [], status: null };
    const buildOptions = () =>
      buildAutocompleteOptions({
        activeFileMention,
        commandFilterQuery,
        commands: commandsQuery.commands,
        pluginCommands: pluginClientSlashCommands,
        pluginNames,
        activeSlashCommand,
        fileSuggestions: fileSuggestionsQuery.data ?? [],
        isDraftContext,
        mode,
        t,
      });
    if (mode === "file") {
      if (mentionSource === "sessions")
        return {
          options: scopeOptions,
          status: scopeOptions.length ? null : { kind: "empty", message: emptyMessage },
        };
      return resolveFileMenu({
        options: buildOptions,
        isPending: fileSuggestionsQuery.isPending,
        isLoading: fileSuggestionsQuery.isLoading,
        error: fileSuggestionsQuery.error,
        t,
      });
    }
    return resolveCommandMenu({
      commandsState,
      options: buildOptions,
      providerLabel,
      error: commandsQuery.error,
      onRetry: retryCommands,
      emptyText: commandsEmptyText,
      t,
    });
  }, [
    activeFileMention,
    activeSlashCommand,
    commandFilterQuery,
    commandsEmptyText,
    commandsQuery.commands,
    commandsQuery.error,
    commandsState,
    fileSuggestionsQuery.data,
    fileSuggestionsQuery.error,
    fileSuggestionsQuery.isLoading,
    fileSuggestionsQuery.isPending,
    isDraftContext,
    emptyMessage,
    isVisible,
    mode,
    mentionSource,
    pluginClientSlashCommands,
    pluginNames,
    providerLabel,
    retryCommands,
    scopeOptions,
    t,
  ]);

  const onSelectOption = useCallback(
    (option: AutocompleteOption, snapshot?: AgentAutocompleteInputSnapshot) => {
      const selected = option as AgentAutocompleteOption;
      const current = resolveAgentAutocompleteSnapshot({
        input: snapshot,
        userInput,
        cursorIndex,
        activeSlashCommand,
        activeFileMention,
      });
      const selectedIsCommand =
        selected.type === "client_command" ||
        selected.type === "plugin_command" ||
        selected.type === "provider_command";
      if (snapshot && selectedIsCommand && !current.slashCommand) return;
      if (
        selected.type === "client_command" &&
        selected.command.execution === "immediate" &&
        canExecuteClientSlashCommand &&
        onClientSlashCommand
      ) {
        onClientSlashCommand(selected.command);
        return;
      }

      if (selectedIsCommand) {
        const command = `/${selected.id}`;
        if (!current.slashCommand) {
          setUserInput(`${command} `);
          onAutocompleteApplied?.();
          return;
        }

        const next = insertPickedToken({
          text: current.text,
          range: current.slashCommand,
          token: command,
        });
        setUserInput(next.text, next.selection);
        onAutocompleteApplied?.();
        return;
      }

      if (!current.fileMention) return;
      applyFileMentionSelection({
        selected,
        text: current.text,
        mention: current.fileMention,
        setUserInput,
        onAutocompleteApplied,
        onSelectSession,
        chooseProject,
        chooseWorkspace,
      });
    },
    [
      canExecuteClientSlashCommand,
      chooseProject,
      chooseWorkspace,
      onAutocompleteApplied,
      onClientSlashCommand,
      onSelectSession,
      setUserInput,
      userInput,
      cursorIndex,
      activeFileMention,
      activeSlashCommand,
    ],
  );

  const selectOptionFromKeyPress = useCallback(
    (option: AutocompleteOption, event?: AgentAutocompleteKeyPressEvent) => {
      // The cursor reaches the menu after paint, so a key can land while the options still
      // belong to an older query. Never pick from that list. A click picks what the user sees.
      if (
        mode === "command" &&
        event &&
        !isSameSlashCommand(
          findActiveSlashCommand({
            text: event.input.text,
            cursorIndex: event.input.selection.start,
          }),
          activeSlashCommand,
        )
      ) {
        return;
      }
      onSelectOption(option, event?.input);
    },
    [activeSlashCommand, mode, onSelectOption],
  );

  const { selectedIndex, onKeyPress } = useAutocomplete({
    isVisible,
    options,
    query: resolveAutocompleteQuery(
      mode,
      commandFilterQuery,
      mentionScope?.query ?? fileFilterQuery,
      mentionSource,
      scopeKey,
    ),
    onSelectOption: selectOptionFromKeyPress,
    optionsPosition: sessionAutocompletePosition(mode, mentionSource),
    onEscape: resolveAutocompleteEscape({
      mode,
      mentionSource,
      panel,
      commandAtStart: activeSlashCommand?.position === "start",
      goBack,
      closeMention: onCloseMention,
      clearCommand: () => setUserInput(""),
    }),
  });

  return {
    isVisible,
    options,
    selectedIndex,
    status,
    onSelectOption,
    onKeyPress,
    mentionSource,
    onCloseMention,
    setMentionSource,
    mentionScope,
  };
}

function sessionAutocompletePosition(
  mode: AutocompleteMode,
  mentionSource?: "sessions" | "files",
): "below-input" | undefined {
  if (mode === "file" && mentionSource === "sessions") return sessionMentionOptionsPosition();
  return undefined;
}

function resolveAutocompleteQuery(
  mode: AutocompleteMode,
  commandQuery: string,
  fileQuery: string,
  source?: "sessions" | "files",
  scopeKey?: string,
) {
  return mode === "command" ? commandQuery : `${source ?? "files"}:${scopeKey ?? ""}:${fileQuery}`;
}

// `/` at the start of the text or after whitespace, with a name begun after it.
const COMMAND_CANDIDATE = /(?:^|\s)\/[^\s/"']/;

const NO_PLUGIN_COMMANDS: readonly PluginClientSlashCommand[] = [];

/** Whether `text` holds something that could be a command or skill once the list is known. */
export function hasCommandCandidate(text: string): boolean {
  return COMMAND_CANDIDATE.test(text);
}

export interface UsePromptTokenizerInput {
  serverId: string;
  agentId: string;
  draft?: DraftCommandTarget;
  pluginClientSlashCommands?: readonly PluginClientSlashCommand[];
  listCommands: boolean;
}

/**
 * The tokenizer that shows the agent's files, commands and skills as pills. It lists the agent's
 * commands only while `listCommands` is set, such as while the prompt holds a `/` that could be a
 * command, and changes identity only when the set of names changes.
 */
export function usePromptTokenizer(input: UsePromptTokenizerInput): PromptTokenizer {
  const {
    serverId,
    agentId,
    draft,
    pluginClientSlashCommands = NO_PLUGIN_COMMANDS,
    listCommands,
  } = input;
  const { isDraftContext, canListCommands, canLoadCommands, commandsQuery } = useCommandCatalog({
    serverId,
    agentId,
    draft,
    load: listCommands,
  });
  const hasCommands = canLoadCommands && canListCommands;
  const commands = commandsQuery.commands;
  const promptCommands = useMemo(
    () =>
      hasCommands
        ? promptCommandsOf(
            availableCommandsOf({
              commands,
              pluginCommands: pluginClientSlashCommands,
              isDraftContext,
            }),
          )
        : NO_PROMPT_COMMANDS,
    [commands, hasCommands, isDraftContext, pluginClientSlashCommands],
  );
  return useTokenizerFor(promptCommands);
}

/**
 * One tokenizer per distinct command list. A new list can hold the same names, so it is compared by
 * value: a new tokenizer makes the editor read its pills again.
 */
function useTokenizerFor(commands: PromptCommands): PromptTokenizer {
  const key = JSON.stringify(commands);
  const [built, setBuilt] = useState(() => ({ key, tokenizer: createPromptTokenizer(commands) }));
  if (built.key === key) return built.tokenizer;
  const next = { key, tokenizer: createPromptTokenizer(commands) };
  setBuilt(next);
  return next.tokenizer;
}
