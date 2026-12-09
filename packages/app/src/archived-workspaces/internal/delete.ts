import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { useOptionalToast } from "@/contexts/toast-context";
import { getFocusedWorkspaceSelection } from "@/navigation/workspace-route-navigation";
import { selectHostFeature, useHostFeature, useHostFeatureMap } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { confirmDialog, type ConfirmDialogInput } from "@/utils/confirm-dialog";
import { redirectIfArchivingActiveWorkspace } from "@/utils/sidebar-workspace-archive-redirect";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { toArchiveErrorMessage } from "./errors";
import type { ArchivedWorkspace } from "./hosts";
import { forgetArchivedWorkspace, refreshArchivedWorkspaces } from "./live-hosts";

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

export interface DeleteArchivedWorkspaceDeps {
  confirm(input: ConfirmDialogInput): Promise<boolean>;
  supportsDeletion(serverId: string): boolean;
  getClient(serverId: string): Pick<DaemonClient, "deleteArchivedWorkspace"> | null;
  forget(serverId: string, workspaceId: string): void;
  refresh(serverId: string): void;
  purgeLayout(serverId: string, workspaceId: string): void;
  redirectIfOpen(serverId: string, workspaceId: string): void;
  toastError(message: string): void;
  text(key: string, values?: Record<string, string | number>): string;
}

/** One delete at a time, shared by the sidebar row and the Show all list. */
const useDeletionFlight = create<{ key: string | null }>(() => ({ key: null }));

export function resetArchivedWorkspaceDeletionForTests(): void {
  useDeletionFlight.setState({ key: null });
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
  if (workspaceKey) useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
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

function createDefaultDeps(
  text: DeleteArchivedWorkspaceDeps["text"],
  toastError: DeleteArchivedWorkspaceDeps["toastError"],
): DeleteArchivedWorkspaceDeps {
  return {
    confirm: confirmDialog,
    supportsDeletion: (serverId) =>
      selectHostFeature(useSessionStore.getState(), serverId, DELETION_FEATURE),
    getClient: (serverId) => getHostRuntimeStore().getClient(serverId),
    forget: forgetArchivedWorkspace,
    refresh: refreshArchivedWorkspaces,
    purgeLayout,
    redirectIfOpen,
    toastError,
    text,
  };
}

export async function deleteArchivedWorkspace(
  target: ArchivedWorkspaceDeleteTarget,
  deps: DeleteArchivedWorkspaceDeps,
): Promise<void> {
  if (useDeletionFlight.getState().key || !target.archiveTimestamp) return;
  useDeletionFlight.setState({ key: target.key });
  const fail = (error: unknown) => {
    deps.toastError(
      deps.text("archivedWorkspaces.deleteFailed", { reason: toArchiveErrorMessage(error) }),
    );
    deps.refresh(target.serverId);
  };
  try {
    if (!deps.supportsDeletion(target.serverId)) return;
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

    const client = deps.getClient(target.serverId);
    if (!client) throw new Error(deps.text("archivedWorkspaces.hostUnavailable"));
    await client.deleteArchivedWorkspace(target.workspaceId, target.archiveTimestamp);
    deps.forget(target.serverId, target.workspaceId);
    deps.purgeLayout(target.serverId, target.workspaceId);
    deps.redirectIfOpen(target.serverId, target.workspaceId);
    deps.refresh(target.serverId);
  } catch (error) {
    fail(error);
  } finally {
    useDeletionFlight.setState({ key: null });
  }
}

export function useDeleteArchivedWorkspace(): {
  pending: boolean;
  flightKey: string | null;
  remove(target: ArchivedWorkspaceDeleteTarget): Promise<void>;
} {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const flightKey = useDeletionFlight((state) => state.key);
  const text = useCallback<DeleteArchivedWorkspaceDeps["text"]>(
    (key, values) => t(key, values),
    [t],
  );
  const toastError = useCallback(
    (message: string) => {
      toast?.show(message, { variant: "error" });
    },
    [toast],
  );
  const remove = useCallback(
    (target: ArchivedWorkspaceDeleteTarget) =>
      deleteArchivedWorkspace(target, createDefaultDeps(text, toastError)),
    [text, toastError],
  );
  return { pending: flightKey !== null, flightKey, remove };
}
