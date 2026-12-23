import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createElement, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { useOptionalToast } from "@/contexts/toast-context";
import { getFocusedWorkspaceSelection } from "@/navigation/workspace-route-navigation";
import { selectHostFeature, useHostFeature, useHostFeatureMap } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { reportArchiveDeletion } from "@/stores/archive-deletions";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { confirmDialog, type ConfirmDialogInput } from "@/utils/confirm-dialog";
import { redirectIfArchivingActiveWorkspace } from "@/utils/sidebar-workspace-archive-redirect";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useWorkspaceTabWidthStore } from "@/workspace-tabs/tab-width-store";
import {
  ArchivedWorkspaceDeleteNoticeToast,
  type ArchivedWorkspaceDeleteNotice,
  type ArchivedWorkspaceDeleteNoticeAction,
} from "./delete-notice";
import { toArchiveErrorMessage } from "./errors";
import type { ArchivedWorkspace } from "./hosts";

export interface ArchivedWorkspaceDeleteTarget {
  key: string;
  serverId: string;
  workspaceId: string;
  name: string;
  /** Payload `archivedAt`, sent back unchanged. */
  archiveTimestamp: string;
  /** Attached Paseo sessions the confirmation counts. */
  sessionCount?: number;
}

type ArchivedWorkspaceDeleteClient = Pick<DaemonClient, "deleteArchivedWorkspace"> &
  Partial<{
    listArchivedWorkspaces: (options: {
      limit: number;
      workspaceId?: string;
      includeBackground?: boolean;
    }) => Promise<{ workspaces: Array<{ workspaceId: string }>; hasMore: boolean }>;
    fetchWorkspace: (workspaceId: string) => Promise<unknown>;
    archiveAgent: (agentId: string) => Promise<{ archivedAt: string }>;
  }>;

export interface DeleteArchivedWorkspaceDeps {
  confirm(input: ConfirmDialogInput): Promise<boolean>;
  supportsDeletion(serverId: string): boolean;
  getClient(serverId: string): ArchivedWorkspaceDeleteClient | null;
  reportDeleted(key: string): void;
  purgeLayout(serverId: string, workspaceId: string): void | Promise<void>;
  redirectIfOpen(serverId: string, workspaceId: string): void;
  showNotice(notice: ArchivedWorkspaceDeleteNotice): void;
  openAgent(serverId: string, workspaceId: string, agentId: string): void;
  text(key: string, values?: Record<string, string | number>): string;
}

/** Per-target flights, shared by the sidebar row and the Show all list. */
const useDeletionFlight = create<{ keys: ReadonlySet<string> }>(() => ({ keys: new Set() }));

export function resetArchivedWorkspaceDeletionForTests(): void {
  useDeletionFlight.setState({ keys: new Set() });
}

function flightKeyFor(target: Pick<ArchivedWorkspaceDeleteTarget, "serverId" | "workspaceId">) {
  return `${target.serverId}:${target.workspaceId}`;
}

export function isArchivedWorkspaceDeletionPending(
  flightKeys: ReadonlySet<string>,
  target?: Pick<ArchivedWorkspaceDeleteTarget, "serverId" | "workspaceId"> | null,
): boolean {
  return target ? flightKeys.has(flightKeyFor(target)) : flightKeys.size > 0;
}

function claimDeletionFlight(key: string): boolean {
  const current = useDeletionFlight.getState();
  if (current.keys.has(key)) return false;
  useDeletionFlight.setState({ keys: new Set([...current.keys, key]) });
  return true;
}

function releaseDeletionFlight(key: string): void {
  const current = useDeletionFlight.getState();
  if (!current.keys.has(key)) return;
  const next = new Set(current.keys);
  next.delete(key);
  useDeletionFlight.setState({ keys: next });
}

// COMPAT(archivedWorkspaceDeletion): added in v0.21.0, remove gate after 2027-06-10.
const DELETION_FEATURE = "archivedWorkspaceDeletion";

export function useArchivedWorkspaceDeletion(serverId: string | null | undefined): boolean {
  return useHostFeature(serverId, DELETION_FEATURE);
}

export function useArchivedWorkspaceDeletionMap(
  serverIds: readonly string[],
): ReadonlyMap<string, boolean> {
  return useHostFeatureMap(serverIds, DELETION_FEATURE);
}

export function toArchivedWorkspaceDeleteTarget(
  workspace: ArchivedWorkspace,
): ArchivedWorkspaceDeleteTarget | null {
  if (!workspace.archiveTimestamp) return null;
  return {
    key: workspace.key,
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    name: workspace.name,
    archiveTimestamp: workspace.archiveTimestamp,
    sessionCount: workspace.archivedAgentCount,
  };
}

function purgeLayout(serverId: string, workspaceId: string): void {
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  if (!workspaceKey) return;
  useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  useWorkspaceTabWidthStore.getState().resetWorkspace(workspaceKey);
}

/**
 * Leaves the deleted workspace's route. An archived workspace is not in the active list, so the
 * existing archive redirect lands on the host root; a descriptor that is still listed uses the
 * same new-workspace route as archiving.
 */
function redirectIfOpen(serverId: string, workspaceId: string): void {
  redirectIfArchivingActiveWorkspace({
    serverId,
    workspaceId,
    activeWorkspaceSelection: getFocusedWorkspaceSelection(),
  });
}

function openActiveAgent(serverId: string, workspaceId: string, agentId: string): void {
  navigateToAgent({ serverId, agentId, workspaceId, pin: true });
  usePanelStore.getState().showMobileAgent();
}

function createDefaultDeps(
  text: DeleteArchivedWorkspaceDeps["text"],
  showNotice: DeleteArchivedWorkspaceDeps["showNotice"],
): DeleteArchivedWorkspaceDeps {
  return {
    confirm: confirmDialog,
    supportsDeletion: (serverId) =>
      selectHostFeature(useSessionStore.getState(), serverId, DELETION_FEATURE),
    getClient: (serverId) => getHostRuntimeStore().getClient(serverId),
    reportDeleted: (key) => reportArchiveDeletion(key),
    purgeLayout,
    redirectIfOpen,
    showNotice,
    openAgent: openActiveAgent,
    text,
  };
}

function errorDetails(error: unknown): {
  code?: string;
  activeAgentIds: string[];
  message: string;
} {
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    let code: string | undefined;
    if (typeof record.code === "string") code = record.code;
    else if (typeof record.errorCode === "string") code = record.errorCode;
    const activeAgentIds = Array.isArray(record.activeAgentIds)
      ? record.activeAgentIds.filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        )
      : [];
    let message: string;
    if (typeof record.userMessage === "string") message = record.userMessage;
    else if (error instanceof Error) message = error.message;
    else message = String(error);
    return { code, activeAgentIds, message };
  }
  return { activeAgentIds: [], message: String(error) };
}

function transportFailureKind(error: unknown): "timeout" | "disconnected" | null {
  const { code, message } = errorDetails(error);
  if (code === "DAEMON_REQUEST_TIMEOUT") return "timeout";
  if (code === "DAEMON_CONNECTION_LOST" || code === "DAEMON_IDENTITY_MISMATCH") {
    return "disconnected";
  }
  if (/No response to .*workspace\.archive\.delete|timed out/i.test(message)) {
    return "timeout";
  }
  return null;
}

async function reconcileAfterUncertainDelete(
  client: ArchivedWorkspaceDeleteClient,
  target: ArchivedWorkspaceDeleteTarget,
): Promise<"deleted" | "present" | "unknown"> {
  if (!client.listArchivedWorkspaces) return "unknown";
  try {
    const listed = await client.listArchivedWorkspaces({
      limit: 1,
      workspaceId: target.workspaceId,
      includeBackground: true,
    });
    if (listed.workspaces.some((workspace) => workspace.workspaceId === target.workspaceId)) {
      return "present";
    }
  } catch {
    return "unknown";
  }
  if (client.fetchWorkspace) {
    try {
      if (await client.fetchWorkspace(target.workspaceId)) return "present";
    } catch {
      return "unknown";
    }
  }
  return "deleted";
}

async function cleanupAfterDelete(
  target: ArchivedWorkspaceDeleteTarget,
  deps: DeleteArchivedWorkspaceDeps,
): Promise<unknown | null> {
  let firstFailure: unknown | null = null;
  try {
    await deps.purgeLayout(target.serverId, target.workspaceId);
  } catch (error) {
    firstFailure = error;
  }
  try {
    deps.redirectIfOpen(target.serverId, target.workspaceId);
  } catch (error) {
    firstFailure ??= error;
  }
  return firstFailure;
}

async function finishSuccessfulDelete(
  target: ArchivedWorkspaceDeleteTarget,
  deps: DeleteArchivedWorkspaceDeps,
): Promise<void> {
  let reportFailure: unknown | null = null;
  try {
    deps.reportDeleted(`workspace:${target.serverId}:${target.workspaceId}`);
  } catch (error) {
    reportFailure = error;
  }
  const cleanupFailure = await cleanupAfterDelete(target, deps);
  const localFailure = cleanupFailure ?? reportFailure;
  if (localFailure) {
    deps.showNotice({
      variant: "warning",
      testID: "archived-workspace-delete-cleanup-failed",
      message: deps.text("archivedWorkspaces.cleanupFailed", {
        reason: toArchiveErrorMessage(localFailure),
      }),
    });
  }
}

async function rearchiveActiveAgentsAndRetry(
  target: ArchivedWorkspaceDeleteTarget,
  client: ArchivedWorkspaceDeleteClient,
  agentIds: readonly string[],
  deps: DeleteArchivedWorkspaceDeps,
): Promise<void> {
  try {
    if (!client.archiveAgent) {
      throw new Error(deps.text("archivedWorkspaces.deleteErrors.rearchiveUnavailable"));
    }
    const results = await Promise.allSettled(
      agentIds.map((agentId) => client.archiveAgent!(agentId)),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    await deleteArchivedWorkspace(target, deps, { skipConfirm: true });
  } catch (error) {
    deps.showNotice({
      variant: "error",
      message: deps.text("archivedWorkspaces.deleteFailed", {
        reason: toArchiveErrorMessage(error),
      }),
    });
  }
}

function actionsForDeleteFailure(
  target: ArchivedWorkspaceDeleteTarget,
  client: ArchivedWorkspaceDeleteClient,
  deps: DeleteArchivedWorkspaceDeps,
  code: string | undefined,
  activeAgentIds: readonly string[],
): ArchivedWorkspaceDeleteNoticeAction[] {
  if (code === "active_agents") {
    const firstAgentId = activeAgentIds[0];
    const actions: ArchivedWorkspaceDeleteNoticeAction[] = [];
    if (firstAgentId && client.archiveAgent) {
      actions.push({
        label: deps.text("archivedWorkspaces.deleteErrors.rearchiveAndRetry"),
        testID: "archived-workspace-delete-rearchive-retry",
        onPress: () => {
          void rearchiveActiveAgentsAndRetry(target, client, activeAgentIds, deps);
        },
      });
    }
    if (firstAgentId) {
      actions.push({
        label: deps.text("archivedWorkspaces.deleteErrors.openActiveSession"),
        testID: "archived-workspace-delete-open-active-session",
        onPress: () => deps.openAgent(target.serverId, target.workspaceId, firstAgentId),
      });
    }
    return actions;
  }
  if (code === "partial_failure") {
    return [
      {
        label: deps.text("archivedWorkspaces.deleteErrors.continueCleanup"),
        testID: "archived-workspace-delete-continue-cleanup",
        onPress: () => {
          void deleteArchivedWorkspace(target, deps, { skipConfirm: true });
        },
      },
    ];
  }
  return [];
}

function showDeleteFailure(
  target: ArchivedWorkspaceDeleteTarget,
  client: ArchivedWorkspaceDeleteClient,
  deps: DeleteArchivedWorkspaceDeps,
  error: unknown,
): void {
  const details = errorDetails(error);
  const code =
    details.code ?? (/active agent/i.test(details.message) ? "active_agents" : undefined);
  let message: string;
  switch (code) {
    case "active_agents":
      message =
        details.activeAgentIds.length > 0
          ? deps.text("archivedWorkspaces.deleteErrors.activeAgents", {
              count: details.activeAgentIds.length,
            })
          : deps.text("archivedWorkspaces.deleteErrors.activeAgentsUnknown");
      break;
    case "partial_failure":
      message = deps.text("archivedWorkspaces.deleteErrors.partialFailure");
      break;
    case "not_archived":
      message = deps.text("archivedWorkspaces.deleteErrors.notArchived");
      break;
    case "archive_changed":
      message = deps.text("archivedWorkspaces.deleteErrors.archiveChanged");
      break;
    case "workspace_not_found":
      message = deps.text("archivedWorkspaces.deleteErrors.workspaceNotFound");
      break;
    case "deletion_failed":
      message = deps.text("archivedWorkspaces.deleteErrors.deletionFailed");
      break;
    default:
      message = deps.text("archivedWorkspaces.deleteErrors.generic");
      break;
  }
  deps.showNotice({
    variant: "error",
    message,
    actions: actionsForDeleteFailure(target, client, deps, code, details.activeAgentIds),
  });
}

export async function deleteArchivedWorkspace(
  target: ArchivedWorkspaceDeleteTarget,
  deps: DeleteArchivedWorkspaceDeps,
  options: { skipConfirm?: boolean } = {},
): Promise<void> {
  if (!target.archiveTimestamp) return;
  const flightKey = flightKeyFor(target);
  if (!claimDeletionFlight(flightKey)) return;
  try {
    if (!deps.supportsDeletion(target.serverId)) return;
    if (!options.skipConfirm) {
      const confirmed = await deps.confirm({
        title: deps.text("archivedWorkspaces.deleteTitle", { name: target.name }),
        message:
          target.sessionCount === undefined
            ? deps.text("archivedWorkspaces.deleteMessageWithoutCount", { name: target.name })
            : deps.text("archivedWorkspaces.deleteMessage", {
                name: target.name,
                count: target.sessionCount,
              }),
        confirmLabel: deps.text("archivedWorkspaces.deleteConfirm"),
        cancelLabel: deps.text("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
    }

    const client = deps.getClient(target.serverId);
    if (!client) {
      deps.showNotice({
        variant: "error",
        message: deps.text("archivedWorkspaces.hostUnavailable"),
      });
      return;
    }

    try {
      await client.deleteArchivedWorkspace(target.workspaceId, target.archiveTimestamp);
    } catch (error) {
      const transport = transportFailureKind(error);
      if (!transport) {
        showDeleteFailure(target, client, deps, error);
        return;
      }
      const reconciled = await reconcileAfterUncertainDelete(client, target);
      if (reconciled !== "deleted") {
        deps.showNotice({
          variant: "error",
          message: deps.text(
            transport === "timeout"
              ? "archivedWorkspaces.deleteErrors.timeout"
              : "archivedWorkspaces.deleteErrors.disconnected",
          ),
        });
        return;
      }
    }

    await finishSuccessfulDelete(target, deps);
  } catch (error) {
    deps.showNotice({
      variant: "error",
      message: deps.text("archivedWorkspaces.deleteFailed", {
        reason: toArchiveErrorMessage(error),
      }),
    });
  } finally {
    releaseDeletionFlight(flightKey);
  }
}

export function useDeleteArchivedWorkspace(
  scopedTarget?: Pick<ArchivedWorkspaceDeleteTarget, "serverId" | "workspaceId"> | null,
): {
  pending: boolean;
  flightKey: string | null;
  flightKeys: ReadonlySet<string>;
  remove(target: ArchivedWorkspaceDeleteTarget): Promise<void>;
} {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const flightKeys = useDeletionFlight((state) => state.keys);
  const text = useCallback<DeleteArchivedWorkspaceDeps["text"]>(
    (key, values) => t(key, values),
    [t],
  );
  const showNotice = useCallback<DeleteArchivedWorkspaceDeps["showNotice"]>(
    (notice) => {
      if (!toast) return;
      if (notice.actions && notice.actions.length > 0) {
        toast.show(createElement(ArchivedWorkspaceDeleteNoticeToast, { notice }), {
          variant: notice.variant,
          layout: "action",
          durationMs: 12_000,
          testID: notice.testID,
        });
        return;
      }
      toast.show(notice.message, { variant: notice.variant, testID: notice.testID });
    },
    [toast],
  );
  const remove = useCallback(
    (target: ArchivedWorkspaceDeleteTarget) =>
      deleteArchivedWorkspace(target, createDefaultDeps(text, showNotice)),
    [showNotice, text],
  );
  return {
    pending: isArchivedWorkspaceDeletionPending(flightKeys, scopedTarget),
    flightKey: flightKeys.values().next().value ?? null,
    flightKeys,
    remove,
  };
}
