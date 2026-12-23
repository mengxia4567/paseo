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
  type SessionOrganization,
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

export type ArchivedAgentDeleteClient = Pick<
  DaemonClient,
  "deleteAgent" | "fetchAgent" | "fetchWorkspace" | "setWorkspaceMetadata"
> & {
  fetchAgents?: (options: {
    includeBackground?: boolean;
    filter?: {
      workspaceId?: string;
      includeArchived?: boolean;
      includeBackground?: boolean;
      includeInternal?: boolean;
    };
    page?: { limit: number; cursor?: string };
  }) => Promise<{
    entries: Array<{ agent: { id: string } }>;
    pageInfo: { hasMore: boolean; nextCursor: string | null };
  }>;
};

function organizedAgentIds(state: SessionOrganization): string[] {
  const ids = new Set<string>();
  for (const group of state.groups) {
    for (const agentId of group.members) ids.add(agentId);
  }
  for (const key of state.pinned) {
    if (key.startsWith("agent:")) ids.add(key.slice("agent:".length));
  }
  return [...ids];
}

async function authoritativeWorkspaceAgentIds(
  client: ArchivedAgentDeleteClient,
  workspaceId: string,
): Promise<Set<string> | null> {
  if (!client.fetchAgents) return null;
  try {
    const ids = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const reply = await client.fetchAgents({
        includeBackground: true,
        filter: {
          workspaceId,
          includeArchived: true,
          includeBackground: true,
          includeInternal: true,
        },
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const entry of reply.entries) ids.add(entry.agent.id);
      const next = reply.pageInfo.hasMore ? reply.pageInfo.nextCursor : null;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    } while (cursor);
    return ids;
  } catch {
    return null;
  }
}

export async function removeDeletedMembership(
  client: ArchivedAgentDeleteClient,
  workspaceId: string,
  deleted: readonly string[],
  options: { scanForGhosts?: boolean } = {},
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const latest = await client.fetchWorkspace(workspaceId);
    const raw = latest?.metadata?.[SESSION_ORGANIZATION_KEY] ?? null;
    const current = readSessionOrganization(raw);
    const authoritative = options.scanForGhosts
      ? await authoritativeWorkspaceAgentIds(client, workspaceId)
      : null;
    const drop = new Set(deleted);
    if (authoritative) {
      for (const agentId of organizedAgentIds(current)) {
        if (!authoritative.has(agentId)) drop.add(agentId);
      }
    }
    const next = removeOrganizedAgents(current, [...drop]);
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

export async function deleteArchivedAgentOrConfirmGone(
  client: Pick<DaemonClient, "deleteAgent" | "fetchAgent">,
  workspaceId: string,
  agent: ArchivedAgentDeleteTarget,
): Promise<void> {
  try {
    await client.deleteAgent(agent.id, {
      expectedArchive: { workspaceId, archivedAt: agent.archivedAt },
    });
  } catch (error) {
    try {
      if (!(await client.fetchAgent(agent.id))) return;
    } catch {
      // Preserve the original delete failure when the confirmation lookup also fails.
    }
    throw error;
  }
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function deleteSelectedArchivedAgents(input: {
  client: ArchivedAgentDeleteClient;
  serverId: string;
  workspaceId: string;
  agents: readonly ArchivedAgentDeleteTarget[];
}): Promise<{ deleted: string[]; failures: string[] }> {
  const deleted: string[] = [];
  const failures: string[] = [];
  for (const agent of new Map(input.agents.map((target) => [target.id, target])).values()) {
    try {
      await deleteArchivedAgentOrConfirmGone(input.client, input.workspaceId, agent);
      deleted.push(agent.id);
      reportArchiveDeletion(`archived-agent:${input.serverId}:${agent.id}`);
    } catch (error) {
      failures.push(`${agent.name} — ${errorMessageOf(error)}`);
    }
  }
  return { deleted, failures };
}

async function cleanupAfterArchivedAgentDeletes(input: {
  client: ArchivedAgentDeleteClient;
  serverId: string;
  workspaceId: string;
  deleted: readonly string[];
  organized: boolean;
  canScanGhosts: boolean;
  invalidate: () => Promise<unknown>;
}): Promise<string[]> {
  const warnings: string[] = [];
  if (input.deleted.length > 0) {
    try {
      closeDeletedTabs({ serverId: input.serverId, workspaceId: input.workspaceId }, input.deleted);
    } catch (error) {
      warnings.push(errorMessageOf(error));
    }
    try {
      for (const agentId of input.deleted) {
        getHostRuntimeStore().forgetDeletedAgent(input.serverId, agentId);
      }
    } catch (error) {
      warnings.push(errorMessageOf(error));
    }
  }
  try {
    await input.invalidate();
  } catch (error) {
    warnings.push(errorMessageOf(error));
  }
  if (input.organized && input.deleted.length > 0) {
    try {
      await removeDeletedMembership(input.client, input.workspaceId, input.deleted, {
        scanForGhosts: input.canScanGhosts,
      });
    } catch (error) {
      warnings.push(errorMessageOf(error));
    }
  }
  return warnings;
}

export function useDeleteArchivedAgents(workspace: WorkspaceRef | null) {
  const { t } = useTranslation();
  const serverId = workspace?.serverId;
  const workspaceId = workspace?.workspaceId;
  const client = useHostRuntimeClient(serverId ?? "");
  const supported = useHostFeature(serverId, "archivedAgentDeletion");
  const organized = useHostFeature(serverId, "workspaceSessionOrganization");
  const canScanGhosts = useHostFeature(serverId, "archivedAgentsFilter");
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
            reason: errorMessageOf(error),
          }),
          { variant: "error" },
        );
      try {
        const confirmed = await confirmDialog({
          title: t("archivedAgents.deleteTitle"),
          message: t("archivedAgents.deleteMessage", {
            count: agents.length,
            name: first.name,
          }),
          confirmLabel: t("archivedAgents.deleteConfirm"),
          cancelLabel: t("common.actions.cancel"),
          destructive: true,
        });
        if (!confirmed) return deleted;

        const result = await deleteSelectedArchivedAgents({
          client,
          serverId,
          workspaceId,
          agents,
        });
        deleted.push(...result.deleted);
        const { failures } = result;
        if (failures.length > 0) showError(failures.join("\n"));
        const cleanupWarnings = await cleanupAfterArchivedAgentDeletes({
          client,
          serverId,
          workspaceId,
          deleted,
          organized,
          canScanGhosts,
          invalidate: () =>
            queryClient.invalidateQueries({
              queryKey: ["latestArchivedAgents", serverId, workspaceId],
            }),
        });
        if (cleanupWarnings.length > 0) {
          toast?.show(t("archivedAgents.cleanupFailed", { reason: cleanupWarnings.join("; ") }), {
            variant: "warning",
          });
        }
      } catch (error) {
        showError(error);
      } finally {
        inFlight.current = false;
        setPending(false);
      }
      return deleted;
    },
    [canScanGhosts, client, organized, queryClient, serverId, supported, t, toast, workspaceId],
  );
  return { supported, pending, remove };
}
