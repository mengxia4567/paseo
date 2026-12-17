import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspaceFields } from "@/stores/session-store-hooks/selectors";
import {
  readSessionOrganization,
  SESSION_ORGANIZATION_KEY,
  sessionTabsForBulkClose,
} from "@/workspace-tabs/session-organization";
import {
  closeWorkspacePane,
  closeWorkspaceTab,
  closeWorkspaceTabs,
  reopenClosedWorkspaceTab,
} from "@/workspace-tabs/close";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import type { WorkspaceHostPort } from "./commands";

const PRODUCTION_TAB_CLOSE_HOST = {
  closeTab: closeWorkspaceTab,
  closeTabs: closeWorkspaceTabs,
  closePane: closeWorkspacePane,
  reopenClosedTab: reopenClosedWorkspaceTab,
};

function scheduleAnimationFrame(callback: () => void): () => void {
  const handle = requestAnimationFrame(callback);
  return () => {
    cancelAnimationFrame(handle);
  };
}

export function createWorkspaceHostPort(input: { onUserAction: () => void }): WorkspaceHostPort {
  return {
    layout: useWorkspaceLayoutStore,
    revealTab: revealWorkspaceTab,
    tabs: PRODUCTION_TAB_CLOSE_HOST,
    resolveBulkCloseTabs: ({ workspace, tabs, activeTabId, scope }) => {
      const raw = selectWorkspaceFields(
        useSessionStore.getState(),
        workspace.serverId,
        workspace.workspaceId,
        (descriptor) => descriptor.metadata?.[SESSION_ORGANIZATION_KEY] ?? null,
      );
      const organization = readSessionOrganization(raw);
      return sessionTabsForBulkClose([...tabs], activeTabId, organization, scope).map(
        (tab) => tab.tabId,
      );
    },
    onUserAction: input.onUserAction,
    scheduleNextFrame: scheduleAnimationFrame,
  };
}
