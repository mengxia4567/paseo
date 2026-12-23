import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { useStoreWithEqualityFn } from "zustand/traditional";
import equal from "fast-deep-equal";
import { useOptionalToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import { getAgentTabStatusBucket } from "@/agent-presentation";
import {
  useWorkspaceLayoutStore,
  collectAllTabs,
  collectAllPanes,
  selectExplorerSidebarPaneId,
} from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { closeWorkspaceAgentSession } from "@/workspace-tabs/close";
import {
  addAgentToSessionGroup,
  dissolveSessionGroup,
  organizedAgentIds,
  parseSessionOrganization,
  removeOrganizedAgents,
  missingOrganizedTabs,
  renameSessionGroup,
  SESSION_ORGANIZATION_KEY,
} from "./session-organization";
import {
  canCleanupDeletedOrganizedAgents,
  probeGhostSessionIds,
} from "./session-organization-cleanup";
import type { SessionOrganizationUpdate } from "./session-organization-queue";
import {
  getOrganizationQueue,
  setOrganizationQueueRuntime,
} from "./session-organization-queue-registry";

export function useWorkspaceTabOrganization(serverId: string, workspaceId: string) {
  const raw = useOrganizationMetadata(serverId, workspaceId);
  return useMemo(() => parseSessionOrganization(raw).state, [raw]);
}

function useOrganizationMetadata(serverId: string, workspaceId: string) {
  return useWorkspaceFields(
    serverId,
    workspaceId,
    (workspace) => workspace.metadata?.[SESSION_ORGANIZATION_KEY] ?? null,
  );
}

export function useWorkspaceSessions(serverId: string, workspaceId: string | null | undefined) {
  return useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!workspaceId) return [];
      const agents = state.sessions[serverId]?.agents;
      if (!agents) return [];
      return Array.from(agents.values()).flatMap((agent) =>
        agent.workspaceId === workspaceId && !agent.archivedAt && !agent.background
          ? [{ id: agent.id, title: agent.title ?? agent.id.slice(0, 8) }]
          : [],
      );
    },
    equal,
  );
}

export function useSessionGroupStatuses(serverId: string, memberIds: readonly string[]) {
  return useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      const session = state.sessions[serverId];
      return memberIds.flatMap((id) => {
        const agent = session?.agents.get(id);
        if (!agent) return [];
        return [
          {
            id,
            provider: agent.provider,
            bucket: getAgentTabStatusBucket({
              status: agent.status,
              backgroundWork: agent.backgroundWork,
              waitingOn: agent.waitingOn,
              requiresAttention: agent.requiresAttention ?? false,
              attentionReason: agent.attentionReason ?? null,
              pendingPermissionCount: agent.pendingPermissions.length,
              isTurnActive: selectAgentTurnPresentation(session, id).isActive,
            }),
          },
        ];
      });
    },
    equal,
  );
}

export function useSessionOrganization(serverId: string, workspaceId: string) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const toast = useOptionalToast();
  const supported = useHostFeature(serverId, "workspaceSessionOrganization");
  const raw = useOrganizationMetadata(serverId, workspaceId);
  const rawRef = useRef(raw);
  rawRef.current = raw;
  const parsed = useMemo(() => parseSessionOrganization(raw), [raw]);
  const workspaceKey =
    buildWorkspaceTabPersistenceKey({ serverId, workspaceId }) ?? `${serverId}\u0000${workspaceId}`;
  const queue = useMemo(() => getOrganizationQueue(workspaceKey), [workspaceKey]);
  const onQueueError = useCallback(
    (error: unknown) => {
      toast?.show(
        t("workspace.sessionOrganization.saveError", {
          reason: error instanceof Error ? error.message : String(error),
        }),
        { variant: "error" },
      );
    },
    [t, toast],
  );
  useLayoutEffect(() => {
    setOrganizationQueueRuntime(workspaceKey, {
      client,
      workspaceId,
      getRaw: () => rawRef.current,
      onError: onQueueError,
    });
  }, [client, onQueueError, workspaceKey, workspaceId]);
  useEffect(() => {
    queue.observeRaw(raw);
  }, [queue, raw]);
  const queueSnapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const repairRequired = parsed.status === "repair" || queueSnapshot.repairRequired;
  const pending = queueSnapshot.pending;
  const state = queueSnapshot.state ?? parsed.state;
  const agents = useWorkspaceSessions(serverId, supported ? workspaceId : null);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);

  const save = useCallback(
    async (update: SessionOrganizationUpdate, _expected?: unknown) => {
      if (repairRequired) return false;
      return queue.enqueue(update);
    },
    [queue, repairRequired],
  );

  const renameGroup = useCallback(
    (groupId: string, name: string) =>
      save((current) => renameSessionGroup(current, groupId, name)),
    [save],
  );
  const dissolveGroup = useCallback(
    (groupId: string) => save((current) => dissolveSessionGroup(current, groupId)),
    [save],
  );
  const addToGroup = useCallback(
    (groupId: string, agentId: string) =>
      save((current) => addAgentToSessionGroup(current, groupId, agentId)),
    [save],
  );
  const renameAgent = useCallback(
    async (agentId: string, name: string) => {
      if (!client) return false;
      await client.updateAgent(agentId, { name: name.trim() });
      return true;
    },
    [client],
  );
  const closeAgent = useCallback(
    (agentId: string) => {
      if (!workspaceKey) return Promise.resolve(false);
      return closeWorkspaceAgentSession(workspaceKey, agentId);
    },
    [workspaceKey],
  );

  const openAgent = useCallback(
    (agentId: string, paneId?: string) => {
      if (!workspaceKey || !agentsById.has(agentId)) return;
      const layout = useWorkspaceLayoutStore.getState();
      const root = layout.layoutByWorkspace[workspaceKey]?.root;
      const existing = root
        ? collectAllTabs(root).find(
            (tab) => tab.target.kind === "agent" && tab.target.agentId === agentId,
          )
        : undefined;
      if (existing) {
        layout.focusTab(workspaceKey, existing.tabId);
        return;
      }
      layout.openTab({
        workspaceKey,
        target: { kind: "agent", agentId },
        intent: "reveal",
        asTab: true,
        ...(paneId ? { placement: { mode: "pane", paneId } as const } : {}),
      });
    },
    [agentsById, workspaceKey],
  );

  const organizedIds = useMemo(() => organizedAgentIds(state), [state]);
  const missingCandidateKey = useStoreWithEqualityFn(
    useSessionStore,
    (store) => {
      const session = store.sessions[serverId];
      if (!session?.hasHydratedAgents) return "";
      const missing = organizedIds.filter(
        (id) => !session.agents.has(id) && !session.agentDetails.has(id),
      );
      missing.sort();
      return missing.join("\u0000");
    },
    equal,
  );
  const confirmedExistingIds = useRef(new Set<string>());
  useEffect(() => {
    confirmedExistingIds.current = new Set<string>();
  }, [workspaceKey]);
  const hasHydratedAgents = useSessionStore(
    (store) => store.sessions[serverId]?.hasHydratedAgents === true,
  );
  useEffect(() => {
    if (
      !canCleanupDeletedOrganizedAgents({
        supported,
        repairRequired,
        hasHydratedAgents,
        connected,
      }) ||
      !client
    ) {
      return;
    }
    const missing = missingCandidateKey.split("\u0000").filter(Boolean);
    const candidates = missing.filter((id) => !confirmedExistingIds.current.has(id));
    if (candidates.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await probeGhostSessionIds({
          candidateIds: candidates,
          fetchAgent: (agentId) => client.fetchAgent({ agentId, timeout: 15_000 }),
        });
        if (cancelled) return;
        for (const id of result.existing) confirmedExistingIds.current.add(id);
        if (result.deleted.length > 0) {
          await save((current) => removeOrganizedAgents(current, result.deleted));
        }
      } catch {
        // Transient failures keep the members; a later directory update retries.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, connected, hasHydratedAgents, missingCandidateKey, repairRequired, save, supported]);

  return {
    supported,
    state,
    raw,
    pending,
    repairRequired,
    agents,
    agentsById,
    save,
    openAgent,
    renameGroup,
    dissolveGroup,
    addToGroup,
    renameAgent,
    closeAgent,
  };
}

export type SessionOrganizationController = ReturnType<typeof useSessionOrganization>;

export function useMissingOrganizedTabs(
  controller: SessionOrganizationController,
  serverId: string,
  workspaceId: string,
  paneId?: string,
) {
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const layout = useWorkspaceLayoutStore((state) =>
    workspaceKey ? state.layoutByWorkspace[workspaceKey] : undefined,
  );
  const explorer = useWorkspaceLayoutStore((state) =>
    workspaceKey ? selectExplorerSidebarPaneId(state, workspaceKey) : null,
  );
  return useMemo(() => {
    if (!controller.supported) return [];
    const panes = layout
      ? collectAllPanes(layout.root).filter((pane) => !pane.hidden && pane.id !== explorer)
      : [];
    if (paneId && panes.length && panes[0]?.id !== paneId) return [];
    const visibleTabIds = new Set(panes.flatMap((pane) => pane.tabIds));
    const opened = new Set(
      (layout ? collectAllTabs(layout.root) : []).flatMap(({ tabId, target }) =>
        visibleTabIds.has(tabId) && target.kind === "agent" ? [target.agentId] : [],
      ),
    );
    return missingOrganizedTabs(controller.state, controller.agentsById, opened);
  }, [controller.supported, controller.state, controller.agentsById, explorer, layout, paneId]);
}
