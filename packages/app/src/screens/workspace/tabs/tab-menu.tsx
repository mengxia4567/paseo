import React, { Fragment, useCallback, useMemo } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ArrowLeftToLine from "lucide-react-native/icons/arrow-left-to-line";
import ArrowRightToLine from "lucide-react-native/icons/arrow-right-to-line";
import Copy from "lucide-react-native/icons/copy";
import CopyX from "lucide-react-native/icons/copy-x";
import Layers from "lucide-react-native/icons/layers";
import Pencil from "lucide-react-native/icons/pencil";
import Pin from "lucide-react-native/icons/pin";
import PinOff from "lucide-react-native/icons/pin-off";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import X from "lucide-react-native/icons/x";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { useFilePanelOpenWithMenu } from "@/file-panels";
import type { TabMenuContext } from "@/screens/workspace/tabs/tab-strip";
import {
  stepWorkspaceTabWidth,
  WORKSPACE_TAB_WIDTH_MANUAL_MAX,
  workspaceTabManualWidth,
  workspaceTabWidthMode,
} from "@/workspace-tabs/tab-widths";
import { workspaceTabWidthHint, workspaceTabWidthReadout } from "@/workspace-tabs/tab-width-i18n";
import { FileTabMenu } from "@/screens/workspace/use-file-tab-menu";
import {
  buildWorkspaceDesktopTabActions,
  type WorkspaceTabMenuEntry,
  type WorkspaceTabMenuLabels,
} from "@/screens/workspace/workspace-tab-menu";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { Theme } from "@/styles/theme";
import { useWorkspaceRef, useWorkspaceScreenModel } from "@/workspace/context";
import type { WorkspaceRef } from "@/workspace/ref";
import {
  groupForAgent,
  isFixedSession,
  sessionKey,
  toggleSessionPin,
} from "@/workspace-tabs/session-organization";
import type { SessionOrganizationController } from "@/workspace-tabs/use-session-organization";

const DROPDOWN_WIDTH = 220;
const NOOP = () => {};

type PersonalTabMenuEntry = WorkspaceTabMenuEntry & {
  selected?: boolean;
  description?: string;
};

const ThemedX = withUnistyles(X);
const ThemedCopy = withUnistyles(Copy);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedArrowLeftToLine = withUnistyles(ArrowLeftToLine);
const ThemedArrowRightToLine = withUnistyles(ArrowRightToLine);
const ThemedCopyX = withUnistyles(CopyX);
const ThemedPencil = withUnistyles(Pencil);
const ThemedPin = withUnistyles(Pin);
const ThemedPinOff = withUnistyles(PinOff);
const ThemedLayers = withUnistyles(Layers);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface TabMenuProps extends TabMenuContext {
  tab: WorkspaceTabDescriptor;
  /** Scopes "close to the left / right / others". Without it, the tab's own pane. */
  paneId: string | undefined;
  onReloadAgent: (agentId: string) => Promise<void>;
  organization?: SessionOrganizationController;
  onJoinGroup?: (agentId: string) => void;
}

/** The context menu of one workspace tab. */
export function TabMenu({
  tab,
  paneId,
  index,
  tabCount,
  dismissHover,
  width,
  onReloadAgent,
  organization,
  onJoinGroup,
}: TabMenuProps) {
  const { t } = useTranslation();
  const workspace = useWorkspaceRef();
  const { commands, dialogs } = useWorkspaceScreenModel();
  const labels = useMemo<WorkspaceTabMenuLabels>(
    () => ({
      copyResumeCommand: t("workspace.tabs.menu.copyResumeCommand"),
      copyAgentId: t("workspace.tabs.menu.copyAgentId"),
      copyTerminalId: t("workspace.tabs.menu.copyTerminalId"),
      rename: t("workspace.tabs.menu.rename"),
      closeAbove: t("workspace.tabs.menu.closeAbove"),
      closeBelow: t("workspace.tabs.menu.closeBelow"),
      closeLeft: t("workspace.tabs.menu.closeLeft"),
      closeRight: t("workspace.tabs.menu.closeRight"),
      closeOthers: t("workspace.tabs.menu.closeOthers"),
      reloadAgent: t("workspace.tabs.menu.reloadAgent"),
      reloadAgentTooltip: t("workspace.tabs.menu.reloadAgentTooltip"),
      close: t("workspace.tabs.menu.close"),
    }),
    [t],
  );
  const handleRename = useCallback(
    (renamed: WorkspaceTabDescriptor) => {
      dismissHover();
      dialogs.openRenameTab(renamed);
    },
    [dialogs, dismissHover],
  );
  const agentId = tab.target.kind === "agent" ? tab.target.agentId : undefined;
  const fixed = agentId && organization ? isFixedSession(organization.state, agentId) : false;
  const canTogglePin = Boolean(
    agentId && organization?.supported && organization.agentsById.has(agentId),
  );
  const canJoin = Boolean(
    agentId &&
    onJoinGroup &&
    organization?.supported &&
    !groupForAgent(organization.state, agentId),
  );
  const togglePin = useCallback(() => {
    if (!agentId || !organization) return;
    void organization.save((current) => toggleSessionPin(current, sessionKey(agentId)));
    dismissHover();
  }, [agentId, dismissHover, organization]);
  const joinGroup = useCallback(() => {
    if (!agentId || !onJoinGroup) return;
    dismissHover();
    onJoinGroup(agentId);
  }, [agentId, dismissHover, onJoinGroup]);
  const { contextMenuTestId, menuEntries } = useMemo(() => {
    const built = buildWorkspaceDesktopTabActions({
      tab,
      index,
      tabCount,
      onCopyResumeCommand: commands.copy.resumeCommand,
      onCopyAgentId: commands.copy.agentId,
      onCopyTerminalId: commands.copy.terminalId,
      onReloadAgent,
      onRenameTab: handleRename,
      onCloseTab: commands.tabs.close,
      onCloseTabsToLeft: (tabId) => commands.tabs.closeToLeft(tabId, paneId),
      onCloseTabsToRight: (tabId) => commands.tabs.closeToRight(tabId, paneId),
      onCloseOtherTabs: (tabId) => commands.tabs.closeOthers(tabId, paneId),
      labels,
    });
    const personal: PersonalTabMenuEntry[] = [];
    if (width) {
      const mode = workspaceTabWidthMode(width.preference);
      const readout = workspaceTabWidthReadout(mode, width.currentWidth, t);
      const widthHint = workspaceTabWidthHint(mode, t);
      const maxManualWidth = Math.min(width.naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX);
      const personalWidth: PersonalTabMenuEntry[] = [
        {
          kind: "item",
          key: "width-readout",
          label: readout,
          description: widthHint,
          disabled: true,
          testID: `${tab.tabId}-width-readout`,
          onSelect: NOOP,
        },
        {
          kind: "item",
          key: "width-auto",
          label: t("workspace.tabs.menu.widthAuto"),
          description: t("workspace.tabs.menu.widthAutoHint"),
          selected: mode === "auto",
          testID: `${tab.tabId}-width-auto`,
          onSelect: () => {
            width.setWidth(null);
            dismissHover();
          },
        },
        {
          kind: "item",
          key: "width-manual",
          label: t("workspace.tabs.menu.widthManual", { max: WORKSPACE_TAB_WIDTH_MANUAL_MAX }),
          description: t("workspace.tabs.menu.widthManualHint", {
            max: WORKSPACE_TAB_WIDTH_MANUAL_MAX,
          }),
          selected: mode === "manual",
          testID: `${tab.tabId}-width-manual`,
          onSelect: () => {
            width.setWidth(
              typeof width.preference === "number"
                ? width.preference
                : workspaceTabManualWidth(width.naturalFullWidth, width.minWidth),
            );
            dismissHover();
          },
        },
        {
          kind: "item",
          key: "width-full",
          label: t("workspace.tabs.menu.widthFull"),
          description: t("workspace.tabs.menu.widthFullHint"),
          selected: mode === "full",
          testID: `${tab.tabId}-width-full`,
          onSelect: () => {
            width.setWidth("full");
            dismissHover();
          },
        },
        {
          kind: "item",
          key: "shorten",
          label: t("workspace.tabs.menu.shorten"),
          testID: `${tab.tabId}-shorten`,
          disabled: width.currentWidth <= width.minWidth,
          onSelect: () => {
            width.setWidth(
              stepWorkspaceTabWidth({
                width: width.currentWidth,
                delta: -32,
                minWidth: width.minWidth,
                naturalFullWidth: width.naturalFullWidth,
                preference: width.preference,
              }),
            );
            dismissHover();
          },
        },
        {
          kind: "item",
          key: "lengthen",
          label: t("workspace.tabs.menu.lengthen"),
          testID: `${tab.tabId}-lengthen`,
          disabled: mode === "full" || width.currentWidth >= maxManualWidth,
          onSelect: () => {
            width.setWidth(
              stepWorkspaceTabWidth({
                width: width.currentWidth,
                delta: 32,
                minWidth: width.minWidth,
                naturalFullWidth: width.naturalFullWidth,
                preference: width.preference,
              }),
            );
            dismissHover();
          },
        },
      ];
      personal.push(...personalWidth);
    }
    if (!canTogglePin && !canJoin && personal.length === 0) return built;
    if (canTogglePin) {
      personal.push({
        kind: "item",
        key: "pin",
        label: t(
          fixed ? "workspace.sessionOrganization.unpinTab" : "workspace.sessionOrganization.pinTab",
        ),
        icon: fixed ? "pin-off" : "pin",
        testID: `${tab.tabId}-pin`,
        onSelect: togglePin,
      });
    }
    if (canJoin) {
      personal.push({
        kind: "item",
        key: "join",
        label: t("workspace.sessionOrganization.joinGroup"),
        icon: "layers",
        testID: `${tab.tabId}-join`,
        onSelect: joinGroup,
      });
    }
    return {
      ...built,
      menuEntries: [...personal, ...built.menuEntries] as PersonalTabMenuEntry[],
    };
  }, [
    canJoin,
    canTogglePin,
    commands,
    dismissHover,
    fixed,
    handleRename,
    index,
    joinGroup,
    labels,
    onReloadAgent,
    paneId,
    t,
    tab,
    tabCount,
    togglePin,
    width,
  ]);
  const content = { workspace, tab, testId: contextMenuTestId, entries: menuEntries };

  if (menuEntries.some((entry) => entry.kind === "file-panel-open-with")) {
    return <FileTabMenuContent {...content} />;
  }
  return renderTabMenuContent(content);
}

interface TabMenuContentProps {
  workspace: WorkspaceRef;
  tab: WorkspaceTabDescriptor;
  testId: string;
  entries: readonly PersonalTabMenuEntry[];
}

function FileTabMenuContent(props: TabMenuContentProps) {
  const { workspace, tab, testId } = props;
  const openWith = useFilePanelOpenWithMenu({ workspace, tabId: tab.tabId }, testId);
  return renderTabMenuContent({ ...props, openWith });
}

function renderTabMenuContent({
  workspace,
  tab,
  testId,
  entries,
  openWith,
}: TabMenuContentProps & { openWith?: ReturnType<typeof useFilePanelOpenWithMenu> }) {
  return (
    <ContextMenuContent
      align="start"
      minWidth={DROPDOWN_WIDTH}
      pages={openWith?.pages}
      testID={testId}
    >
      {entries.map((entry) => {
        if (entry.kind === "separator") return <ContextMenuSeparator key={entry.key} />;
        if (entry.kind === "file-actions") {
          return (
            <FileTabMenu key={entry.key} workspace={workspace} tab={tab} testIDBase={testId} />
          );
        }
        if (entry.kind === "file-panel-open-with") {
          return <Fragment key={entry.key}>{openWith?.trigger}</Fragment>;
        }
        return <TabContextMenuItem key={entry.key} entry={entry} />;
      })}
    </ContextMenuContent>
  );
}

function TabContextMenuItem({ entry }: { entry: Extract<PersonalTabMenuEntry, { kind: "item" }> }) {
  const leading = useMemo(() => {
    switch (entry.icon) {
      case "copy":
        return <ThemedCopy size={16} uniProps={mutedColorMapping} />;
      case "rotate-cw":
        return <ThemedRotateCw size={16} uniProps={mutedColorMapping} />;
      case "arrow-left-to-line":
        return <ThemedArrowLeftToLine size={16} uniProps={mutedColorMapping} />;
      case "arrow-right-to-line":
        return <ThemedArrowRightToLine size={16} uniProps={mutedColorMapping} />;
      case "copy-x":
        return <ThemedCopyX size={16} uniProps={mutedColorMapping} />;
      case "pencil":
        return <ThemedPencil size={16} uniProps={mutedColorMapping} />;
      case "pin":
        return <ThemedPin size={16} uniProps={mutedColorMapping} />;
      case "pin-off":
        return <ThemedPinOff size={16} uniProps={mutedColorMapping} />;
      case "layers":
        return <ThemedLayers size={16} uniProps={mutedColorMapping} />;
      case "x":
        return <ThemedX size={16} uniProps={mutedColorMapping} />;
      default:
        return undefined;
    }
  }, [entry.icon]);
  const trailing = useMemo(
    () => (entry.hint ? <Text style={styles.menuItemHint}>{entry.hint}</Text> : undefined),
    [entry.hint],
  );
  return (
    <ContextMenuItem
      testID={entry.testID}
      disabled={entry.disabled}
      destructive={entry.destructive}
      selected={entry.selected}
      description={entry.description}
      onSelect={entry.onSelect}
      tooltip={entry.tooltip}
      leading={leading}
      trailing={trailing}
    >
      {entry.label}
    </ContextMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  menuItemHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
