import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import equal from "fast-deep-equal";
import { useOptionalToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHostRuntimeClient } from "@/runtime/host-runtime";
import { reportArchiveDeletion } from "@/stores/archive-deletions";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import {
  readSessionOrganization,
  removeOrganizedAgents,
  SESSION_ORGANIZATION_KEY,
} from "@/workspace-tabs/session-organization";
import type { WorkspaceRef } from "./use-archived-agents";

export interface ArchivedAgentDeleteTarget extends WorkspaceRef {
  id: string;
  name: string;
  archivedAt: string;
}

function closeDeletedTabs(workspace: WorkspaceRef, deleted: readonly string[]) {
  const workspaceKey = buildWorkspaceTabPersistenceKey(workspace);
  if (!workspaceKey) return;
  const layout = useWorkspaceLayoutStore.getState();
  const root = layout.layoutByWorkspace[workspaceKey]?.root;
  const tabs = root ? collectAllTabs(root) : [];
  const sheets = layout.sheetsByWorkspace[workspaceKey] ?? [];
  const drop = new Set(deleted);
  for (const agentId of drop) {
    layout.unpinAgent(workspaceKey, agentId);
  }
  for (const tab of [...tabs, ...sheets.map((sheet) => sheet.tab)]) {
    if (tab.target.kind === "agent" && drop.has(tab.target.agentId)) {
      layout.closeTab(workspaceKey, tab.tabId);
    }
  }
}

async function removeDeletedMembership(
  client: DaemonClient,
  workspaceId: string,
  deleted: readonly string[],
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const latest = await client.fetchWorkspace(workspaceId);
    const raw = latest?.metadata?.[SESSION_ORGANIZATION_KEY] ?? null;
    const current = readSessionOrganization(raw);
    const next = removeOrganizedAgents(current, deleted);
    if (equal(current, next)) return;
    try {
      await client.setWorkspaceMetadata(
        workspaceId,
        { [SESSION_ORGANIZATION_KEY]: next },
        undefined,
        { [SESSION_ORGANIZATION_KEY]: raw },
      );
      return;
    } catch (error) {
      if (
        attempt === 1 ||
        !(error instanceof Error) ||
        !error.message.includes("metadata changed")
      ) {
        throw error;
      }
    }
  }
}

export function useDeleteArchivedAgents(workspace: WorkspaceRef | null) {
  const { t } = useTranslation();
  const serverId = workspace?.serverId;
  const workspaceId = workspace?.workspaceId;
  const client = useHostRuntimeClient(serverId ?? "");
  const supported = useHostFeature(serverId, "archivedAgentDeletion");
  const organized = useHostFeature(serverId, "workspaceSessionOrganization");
  const queryClient = useQueryClient();
  const toast = useOptionalToast();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);

  const remove = useCallback(
    async (agents: readonly ArchivedAgentDeleteTarget[]): Promise<string[]> => {
      const first = agents[0];
      if (!client || !supported || !serverId || !workspaceId || !first || inFlight.current) {
        return [];
      }
      if (
        agents.some((agent) => agent.serverId !== serverId || agent.workspaceId !== workspaceId)
      ) {
        return [];
      }
      inFlight.current = true;
      setPending(true);
      const deleted: string[] = [];
      const showError = (error: unknown) =>
        toast?.show(
          t("archivedAgents.deleteFailed", {
            reason: error instanceof Error ? error.message : String(error),
          }),
          { variant: "error" },
        );
      try {
        const confirmed = await confirmDialog({
          title: t("archivedAgents.deleteTitle"),
          message:
            agents.length === 1
              ? t("archivedAgents.deleteOne", { name: first.name })
              : t("archivedAgents.deleteMany", { count: agents.length }),
          confirmLabel: t("archivedAgents.deleteConfirm"),
          cancelLabel: t("common.actions.cancel"),
          destructive: true,
        });
        if (!confirmed) return deleted;

        const failures: string[] = [];
        for (const agent of new Map(agents.map((target) => [target.id, target])).values()) {
          try {
            await client.deleteAgent(agent.id, {
              expectedArchive: { workspaceId, archivedAt: agent.archivedAt },
            });
            deleted.push(agent.id);
            reportArchiveDeletion(`archived-agent:${serverId}:${agent.id}`);
          } catch (error) {
            failures.push(
              `${agent.name} — ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }

        if (failures.length > 0) showError(failures.join("\n"));
        if (deleted.length > 0) {
          closeDeletedTabs({ serverId, workspaceId }, deleted);
          for (const agentId of deleted) {
            getHostRuntimeStore().forgetDeletedAgent(serverId, agentId);
          }
        }
        await queryClient.invalidateQueries({
          queryKey: ["latestArchivedAgents", serverId, workspaceId],
        });
        if (organized && deleted.length > 0) {
          await removeDeletedMembership(client, workspaceId, deleted);
        }
      } catch (error) {
        showError(error);
      } finally {
        inFlight.current = false;
        setPending(false);
      }
      return deleted;
    },
    [client, organized, queryClient, serverId, supported, t, toast, workspaceId],
  );
  return { supported, pending, remove };
}
