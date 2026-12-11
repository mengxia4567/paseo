import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStoreWithEqualityFn } from "zustand/traditional";
import equal from "fast-deep-equal";
import { useOptionalToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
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
import {
  addAgentToSessionGroup,
  dissolveSessionGroup,
  readSessionOrganization,
  missingOrganizedTabs,
  renameSessionGroup,
  SESSION_ORGANIZATION_KEY,
  type SessionOrganization,
} from "./session-organization";

export function useWorkspaceTabOrganization(serverId: string, workspaceId: string) {
  const raw = useOrganizationMetadata(serverId, workspaceId);
  return useMemo(() => readSessionOrganization(raw), [raw]);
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
  const toast = useOptionalToast();
  const supported = useHostFeature(serverId, "workspaceSessionOrganization");
  const raw = useOrganizationMetadata(serverId, workspaceId);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const state = useMemo(() => readSessionOrganization(raw), [raw]);
  const agents = useWorkspaceSessions(serverId, supported ? workspaceId : null);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });

  const save = useCallback(
    async (next: SessionOrganization, expected = raw) => {
      if (!client) return false;
      if (saving.current) {
        toast?.show(t("workspace.sessionOrganization.savePending"), { variant: "error" });
        return false;
      }
      saving.current = true;
      setPending(true);
      try {
        await client.setWorkspaceMetadata(
          workspaceId,
          { [SESSION_ORGANIZATION_KEY]: next },
          undefined,
          { [SESSION_ORGANIZATION_KEY]: expected ?? null },
        );
        return true;
      } catch (error) {
        toast?.show(
          t("workspace.sessionOrganization.saveError", {
            reason: error instanceof Error ? error.message : String(error),
          }),
          { variant: "error" },
        );
        return false;
      } finally {
        saving.current = false;
        setPending(false);
      }
    },
    [client, raw, t, toast, workspaceId],
  );

  const renameGroup = useCallback(
    (groupId: string, name: string) => save(renameSessionGroup(state, groupId, name)),
    [save, state],
  );
  const dissolveGroup = useCallback(
    (groupId: string) => save(dissolveSessionGroup(state, groupId)),
    [save, state],
  );
  const addToGroup = useCallback(
    (groupId: string, agentId: string) => save(addAgentToSessionGroup(state, groupId, agentId)),
    [save, state],
  );
  const renameAgent = useCallback(
    async (agentId: string, name: string) => {
      if (!client) return false;
      await client.updateAgent(agentId, { name: name.trim() });
      return true;
    },
    [client],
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

  return {
    supported,
    state,
    raw,
    pending,
    agents,
    agentsById,
    save,
    openAgent,
    renameGroup,
    dissolveGroup,
    addToGroup,
    renameAgent,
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
