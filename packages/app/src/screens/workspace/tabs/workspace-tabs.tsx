import React, { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { PaneHost } from "@/panels/panel-manifest";
import { AgentTabTooltipBody, toSingleLineTitle } from "@/screens/workspace/tabs/agent-tab-tooltip";
import { TabMenu } from "@/screens/workspace/tabs/tab-menu";
import {
  TabStrip,
  type TabMenuContext,
  type TabStripItem,
  type TabStripProps,
} from "@/screens/workspace/tabs/tab-strip";
import { useReloadAgent } from "@/workspace/use-reload-agent";
import { WorkspaceNewTabMenuContent } from "@/screens/workspace/workspace-new-tab-menu";
import {
  WorkspaceTabPresentationResolver,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useCenterChromeLayout } from "@/shell-layout/provider";
import { usePanelStore } from "@/stores/panel-store";
import {
  useWorkspaceLayoutStore,
  useWorkspaceLayoutStoreHydrated,
  type SheetTab,
} from "@/stores/workspace-layout-store";
import { useClosingWorkspaceTabIds } from "@/workspace-tabs/close";
import type { WorkspaceTabLaunchPurpose } from "@/workspace-tabs/launcher";
import { arrangeSessionTabs } from "@/workspace-tabs/session-organization";
import { SessionJoinDialog } from "@/workspace-tabs/session-organization-controls";
import { collectWorkspaceTabWidthKeys } from "@/workspace-tabs/tab-width-keys";
import { useWorkspaceTabWidthController } from "@/workspace-tabs/tab-width-store";
import {
  useMissingOrganizedTabs,
  useSessionOrganization,
} from "@/workspace-tabs/use-session-organization";
import { useWorkspaceRef, useWorkspaceScreenModel } from "@/workspace/context";

export interface WorkspaceTabsProps extends Pick<
  TabStripProps,
  | "paneId"
  | "isFocused"
  | "externalDndContext"
  | "activeDragTabId"
  | "tabDropPreviewIndex"
  | "showPaneSplitActions"
  | "showPaneMaximizeAction"
  | "paneMaximized"
  | "onTogglePaneMaximized"
  | "onSplitRight"
  | "onSplitDown"
  | "focusModeEnabled"
> {
  /** Defaults to the center column's rail width. */
  availableWidth?: number;
  host?: PaneHost;
  launchPurpose?: WorkspaceTabLaunchPurpose;
  /** The pane's tabs in order. */
  tabs: readonly WorkspaceTabDescriptor[];
  activeTabId: string | null;
}

const NO_SHEETS: readonly SheetTab[] = [];

/** The tab strip of one pane of the enclosing workspace. */
export function WorkspaceTabs({
  host = "main",
  launchPurpose = "primary",
  tabs,
  activeTabId,
  paneId,
  availableWidth,
  ...stripProps
}: WorkspaceTabsProps) {
  const { t } = useTranslation();
  const workspace = useWorkspaceRef();
  const centerChrome = useCenterChromeLayout();
  const { commands } = useWorkspaceScreenModel();
  const closingTabIds = useClosingWorkspaceTabIds(workspace.key);
  const toggleFocusMode = usePanelStore((state) => state.toggleFocusMode);
  const reloadAgent = useReloadAgent(workspace.serverId);
  const organization = useSessionOrganization(workspace.serverId, workspace.workspaceId);
  const tabWidths = useWorkspaceTabWidthController(workspace.key);
  const layoutHydrated = useWorkspaceLayoutStoreHydrated();
  const workspaceLayout = useWorkspaceLayoutStore((state) =>
    workspace.key ? state.layoutByWorkspace[workspace.key] : undefined,
  );
  const workspaceSheets = useWorkspaceLayoutStore((state) =>
    workspace.key ? (state.sheetsByWorkspace[workspace.key] ?? NO_SHEETS) : NO_SHEETS,
  );
  const organizeTabs = host !== "explorer" && organization.supported;
  const missingOrganizedTabs = useMissingOrganizedTabs(
    organization,
    workspace.serverId,
    workspace.workspaceId,
    paneId,
  );
  const [joiningAgentId, setJoiningAgentId] = useState<string | null>(null);
  const closeJoinDialog = useCallback(() => setJoiningAgentId(null), []);

  const loadingName = t("common.states.loading");
  const items = useMemo<TabStripItem[]>(() => {
    const ready: TabStripItem[] = tabs.map((tab) => ({
      tab,
      isActive: tab.tabId === activeTabId,
      isClosing: closingTabIds.has(tab.tabId),
    }));
    if (!organizeTabs) {
      return ready;
    }
    const missingItems: TabStripItem[] = missingOrganizedTabs.map((tab) => ({
      tab,
      isActive: false,
      isClosing: false,
      closed: true,
    }));
    const arrangedItems: TabStripItem[] = [];
    const arranged = arrangeSessionTabs({
      tabs: [...ready, ...missingItems],
      descriptor: (item) => item.tab,
      activeKey: tabs.find((tab) => tab.tabId === activeTabId)?.key ?? "",
      state: organization.state,
    });
    for (const { item, group, fixed } of arranged) {
      arrangedItems.push({
        ...item,
        group,
        fixed,
        groupMemberTabIds: group
          ? tabs.flatMap((tab) =>
              tab.target.kind === "agent" && group.members.includes(tab.target.agentId)
                ? [tab.tabId]
                : [],
            )
          : undefined,
      });
    }
    return arrangedItems;
  }, [activeTabId, closingTabIds, missingOrganizedTabs, organization.state, organizeTabs, tabs]);
  useEffect(() => {
    if (!layoutHydrated || !tabWidths) return;
    tabWidths.prune(
      collectWorkspaceTabWidthKeys({
        layout: workspaceLayout,
        sheets: workspaceSheets,
        paneTabs: tabs,
        paneItems: items,
        pendingTabKeys: [],
        organization: organization.state,
        availableAgentIds: new Set(organization.agentsById.keys()),
      }),
    );
  }, [
    items,
    layoutHydrated,
    organization.agentsById,
    organization.state,
    tabWidths,
    tabs,
    workspaceLayout,
    workspaceSheets,
  ]);
  const panePanelKinds = useMemo(() => items.map((item) => item.tab.kind), [items]);

  const resolvePresentation = useCallback(
    (
      tab: WorkspaceTabDescriptor,
      render: (presentation: WorkspaceTabPresentation, name: string) => ReactElement,
    ) => (
      <WorkspaceTabPresentationResolver tab={tab} workspace={workspace}>
        {(presentation) => {
          const rawName =
            presentation.titleState === "loading" ? loadingName : presentation.tooltip;
          const name = tab.target.kind === "agent" ? toSingleLineTitle(rawName) : rawName;
          return render(presentation, name);
        }}
      </WorkspaceTabPresentationResolver>
    ),
    [loadingName, workspace],
  );

  const handleSelect = useCallback(
    (tabId: string) => {
      // Selecting in the explorer must not move focus away from the main panes.
      if (host === "explorer" && paneId) {
        commands.tabs.selectInPane(paneId, tabId);
        return;
      }
      commands.tabs.reveal(tabId);
    },
    [commands, host, paneId],
  );
  const stripOrganization = useMemo(
    () => (organizeTabs ? { controller: organization, serverId: workspace.serverId } : undefined),
    [organization, organizeTabs, workspace.serverId],
  );
  const renderMenu = useCallback(
    (tab: WorkspaceTabDescriptor, context: TabMenuContext) => (
      <TabMenu
        {...context}
        tab={tab}
        paneId={paneId}
        onReloadAgent={reloadAgent}
        organization={organizeTabs ? organization : undefined}
        onJoinGroup={setJoiningAgentId}
      />
    ),
    [organization, organizeTabs, paneId, reloadAgent],
  );
  const renderTooltip = useCallback(
    (tab: WorkspaceTabDescriptor, name: string) =>
      tab.target.kind === "agent" ? (
        <AgentTabTooltipBody
          serverId={workspace.serverId}
          agentId={tab.target.agentId}
          title={name}
        />
      ) : null,
    [workspace.serverId],
  );
  const renderNewTabMenu = useCallback(
    () => (
      <WorkspaceNewTabMenuContent
        workspace={workspace}
        purpose={launchPurpose}
        host={host}
        panePanelKinds={panePanelKinds}
        paneId={paneId}
      />
    ),
    [host, launchPurpose, paneId, panePanelKinds, workspace],
  );

  return (
    <>
      <TabStrip
        {...stripProps}
        tabs={items}
        resolvePresentation={resolvePresentation}
        paneId={paneId}
        availableWidth={availableWidth ?? centerChrome.tabRailWidth}
        rail={host === "explorer" ? "sidebar" : "surface"}
        onSelect={handleSelect}
        onClose={commands.tabs.close}
        organization={stripOrganization}
        tabWidths={tabWidths}
        onExitFocusMode={toggleFocusMode}
        renderMenu={renderMenu}
        renderTooltip={renderTooltip}
        renderNewTabMenu={renderNewTabMenu}
      />
      {organizeTabs ? (
        <SessionJoinDialog
          controller={organization}
          agentId={joiningAgentId}
          onClose={closeJoinDialog}
        />
      ) : null}
    </>
  );
}
