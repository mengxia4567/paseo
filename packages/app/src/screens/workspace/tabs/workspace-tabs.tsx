import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PaneHost } from "@/panels/panel-manifest";
import { AgentTabTooltipBody, toSingleLineTitle } from "@/screens/workspace/tabs/agent-tab-tooltip";
import { usePruneStaleTabKeys } from "./tab-map-pruning";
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
import type { WorkspaceRef } from "@/workspace/ref";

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
  const { commands, tabMeasurements } = useWorkspaceScreenModel();
  const closingTabIds = useClosingWorkspaceTabIds(workspace.key);
  const toggleFocusMode = usePanelStore((state) => state.toggleFocusMode);
  const reloadAgent = useReloadAgent(workspace.serverId);
  const { presentations, handlePresentation } = useTabPresentations(tabs);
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
  // A tab joins the strip once its panel has described it.
  const { items, pendingTabKeys } = useMemo(() => {
    const ready: TabStripItem[] = [];
    const pending: string[] = [];
    for (const tab of tabs) {
      const presentation = presentations.get(tab.key);
      if (!presentation) {
        pending.push(tab.key);
        continue;
      }
      const name = presentation.titleState === "loading" ? loadingName : presentation.tooltip;
      ready.push({
        tab,
        presentation,
        name: tab.target.kind === "agent" ? toSingleLineTitle(name) : name,
        isActive: tab.tabId === activeTabId,
        isClosing: closingTabIds.has(tab.tabId),
      });
    }
    if (!organizeTabs) {
      return { items: ready, pendingTabKeys: pending };
    }
    const missingItems: TabStripItem[] = missingOrganizedTabs.map((tab): TabStripItem => {
      const title =
        tab.target.kind === "agent"
          ? (organization.agentsById.get(tab.target.agentId)?.title ?? "")
          : "";
      return {
        tab,
        presentation: {
          key: tab.key,
          kind: tab.kind,
          label: title,
          subtitle: "",
          tooltip: "",
          modified: false,
          showCloseButton: false,
          titleState: "ready",
          icon: () => null,
          statusBucket: null,
        },
        name: title,
        isActive: false,
        isClosing: false,
        closed: true,
      };
    });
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
    return { items: arrangedItems, pendingTabKeys: pending };
  }, [
    activeTabId,
    closingTabIds,
    loadingName,
    missingOrganizedTabs,
    organization.agentsById,
    organization.state,
    organizeTabs,
    presentations,
    tabs,
  ]);
  useEffect(() => {
    if (!layoutHydrated || !tabWidths) return;
    tabWidths.prune(
      collectWorkspaceTabWidthKeys({
        layout: workspaceLayout,
        sheets: workspaceSheets,
        paneTabs: tabs,
        paneItems: items,
        pendingTabKeys,
        organization: organization.state,
        availableAgentIds: new Set(organization.agentsById.keys()),
      }),
    );
  }, [
    items,
    layoutHydrated,
    organization.agentsById,
    organization.state,
    pendingTabKeys,
    tabWidths,
    tabs,
    workspaceLayout,
    workspaceSheets,
  ]);
  const panePanelKinds = useMemo(() => items.map((item) => item.tab.kind), [items]);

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
  const handleReorder = useCallback(
    (tabIds: string[]) => {
      if (paneId) {
        commands.tabs.reorder(paneId, tabIds);
      }
    },
    [commands, paneId],
  );
  const handleReorderItems = useCallback(
    (nextItems: TabStripItem[]) => {
      if (!paneId) return;
      const movable = nextItems.filter(({ fixed, closed, group }) => !fixed && !closed && !group);
      const shown = new Set(movable.map(({ tab }) => tab.tabId));
      let index = 0;
      const nextIds = tabs.map((tab) =>
        shown.has(tab.tabId) ? movable[index++]!.tab.tabId : tab.tabId,
      );
      commands.tabs.reorder(paneId, nextIds);
    },
    [commands, paneId, tabs],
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
    (tab: WorkspaceTabDescriptor, name: string) => {
      if (tab.target.kind !== "agent") return null;
      const title = presentations.get(tab.key)?.tooltip || name;
      return (
        <AgentTabTooltipBody
          serverId={workspace.serverId}
          agentId={tab.target.agentId}
          title={title}
        />
      );
    },
    [presentations, workspace.serverId],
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
        pendingTabKeys={pendingTabKeys}
        paneId={paneId}
        availableWidth={availableWidth ?? centerChrome.tabRailWidth}
        rail={host === "explorer" ? "sidebar" : "surface"}
        measurements={tabMeasurements}
        onSelect={handleSelect}
        onClose={commands.tabs.close}
        onReorder={handleReorder}
        onReorderItems={organizeTabs ? handleReorderItems : undefined}
        organization={stripOrganization}
        tabWidths={tabWidths}
        onExitFocusMode={toggleFocusMode}
        renderMenu={renderMenu}
        renderTooltip={renderTooltip}
        renderNewTabMenu={renderNewTabMenu}
      />
      {tabs.map((tab) => (
        <TabPresentationContainer
          key={`${tab.key}:${tab.kind}`}
          tab={tab}
          workspace={workspace}
          onResolve={handlePresentation}
        />
      ))}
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

/**
 * Describing a tab takes its panel's hooks, so each tab needs a component of its own. The strip
 * needs every label to size any chip, so the descriptions are collected here, above it.
 */
function useTabPresentations(tabs: readonly WorkspaceTabDescriptor[]) {
  const [presentations, setPresentations] = useState(
    () => new Map<string, WorkspaceTabPresentation>(),
  );
  // Child layout effects run before the strip's. Collect their descriptions until
  // the strip commits. Between strip commits a child must publish synchronously.
  const pending = useRef<Map<string, WorkspaceTabPresentation> | null>(new Map());
  const publish = useCallback((entries: Iterable<[string, WorkspaceTabPresentation]>) => {
    setPresentations((current) => {
      let next = current;
      for (const [key, value] of entries) {
        if (next.get(key) === value) continue;
        if (next === current) next = new Map(current);
        next.set(key, value);
      }
      return next;
    });
  }, []);
  const handlePresentation = useCallback(
    (key: string, value: WorkspaceTabPresentation) => {
      if (pending.current) {
        pending.current.set(key, value);
        return;
      }
      publish([[key, value]]);
    },
    [publish],
  );

  function flushPresentations() {
    const batch = pending.current;
    pending.current = null;
    if (batch?.size) publish(batch);
    return () => {
      // Layout cleanup precedes the next commit's child layout effects.
      pending.current = new Map();
    };
  }
  useLayoutEffect(flushPresentations);
  const expectedTabKeys = useMemo(() => new Set(tabs.map((tab) => tab.key)), [tabs]);
  usePruneStaleTabKeys(presentations, setPresentations, expectedTabKeys);
  return { presentations, handlePresentation };
}

function TabPresentationContainer({
  tab,
  workspace,
  onResolve,
}: {
  tab: WorkspaceTabDescriptor;
  workspace: WorkspaceRef;
  onResolve: (tabKey: string, presentation: WorkspaceTabPresentation) => void;
}) {
  return (
    <WorkspaceTabPresentationResolver tab={tab} workspace={workspace}>
      {(presentation) => (
        <TabPresentationCommit tabKey={tab.key} presentation={presentation} onResolve={onResolve} />
      )}
    </WorkspaceTabPresentationResolver>
  );
}

function TabPresentationCommit({
  tabKey,
  presentation,
  onResolve,
}: {
  tabKey: string;
  presentation: WorkspaceTabPresentation;
  onResolve: (tabKey: string, presentation: WorkspaceTabPresentation) => void;
}) {
  useLayoutEffect(() => {
    onResolve(tabKey, presentation);
  }, [onResolve, presentation, tabKey]);
  return null;
}
