import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useOptionalToast } from "@/contexts/toast-context";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useSessionOrganization } from "@/workspace-tabs/use-session-organization";
import type { WorkspaceRef } from "./use-archived-agents";

export interface ArchivedAgentDeleteTarget {
  id: string;
  name: string;
}

/** Confirms, deletes archived agents, then drops their tabs and session-group membership. */
export function useDeleteArchivedAgents(workspace: WorkspaceRef | null) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(workspace?.serverId ?? "");
  const organization = useSessionOrganization(
    workspace?.serverId ?? "",
    workspace?.workspaceId ?? "",
  );
  const queryClient = useQueryClient();
  const toast = useOptionalToast();

  return useCallback(
    async (agents: readonly ArchivedAgentDeleteTarget[]) => {
      if (!client || !workspace || agents.length === 0) return false;
      const confirmed = await confirmDialog({
        title: t("archivedAgents.deleteTitle"),
        message:
          agents.length === 1
            ? t("archivedAgents.deleteOne", { name: agents[0]?.name ?? "" })
            : t("archivedAgents.deleteMany", { count: agents.length }),
        confirmLabel: t("archivedAgents.deleteConfirm"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed) return false;

      const deleted: string[] = [];
      for (const agent of agents) {
        try {
          await client.deleteAgent(agent.id);
          deleted.push(agent.id);
        } catch (error) {
          toast?.show(
            t("archivedAgents.deleteFailed", {
              reason: error instanceof Error ? error.message : String(error),
            }),
            { variant: "error" },
          );
          break;
        }
      }
      if (deleted.length === 0) return false;

      if (organization.supported) await organization.forgetAgents(deleted);
      const workspaceKey = buildWorkspaceTabPersistenceKey(workspace);
      if (workspaceKey) {
        const layout = useWorkspaceLayoutStore.getState();
        const root = layout.layoutByWorkspace[workspaceKey]?.root;
        if (root) {
          const drop = new Set(deleted);
          for (const tab of collectAllTabs(root)) {
            if (tab.target.kind === "agent" && drop.has(tab.target.agentId)) {
              layout.closeTab(workspaceKey, tab.tabId);
            }
          }
        }
      }
      await queryClient.invalidateQueries({
        queryKey: ["archivedAgents", workspace.serverId, workspace.workspaceId],
      });
      return true;
    },
    [client, organization, queryClient, t, toast, workspace],
  );
}
