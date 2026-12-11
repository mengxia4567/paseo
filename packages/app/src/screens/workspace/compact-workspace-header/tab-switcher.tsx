import { workspaceTabSwitcherPopoverLayout } from "../workspace-tab-layout";
import {
  arrangeSessionTabs,
  groupForAgent,
  sessionKey,
  toggleSessionPin,
} from "@/workspace-tabs/session-organization";
import {
  ClosedSessionChip,
  SessionGroupChip,
  SessionJoinDialog,
  SessionOrganizationButton,
  SessionPinIcon,
} from "@/workspace-tabs/session-organization-controls";
import {
  useMissingOrganizedTabs,
  useSessionOrganization,
  type SessionOrganizationController,
} from "@/workspace-tabs/use-session-organization";
import { memo, useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { Keyboard, Pressable, Text, View } from "react-native";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import SquarePen from "lucide-react-native/icons/square-pen";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import {
  iconButtonChromeGlyphSize,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { iconLineWidth, useIconStrokeWidth } from "@/components/ui/icon-stroke";
import {
  WorkspaceTabPresentationResolver,
  WorkspaceTabOptionRow,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import { useFilePanelOpenWithMenu, type FilePanelOpenWithMenu } from "@/file-panels";
import { useFileTabMenu } from "@/screens/workspace/use-file-tab-menu";
import { MobileTabTrailingAccessory } from "@/screens/workspace/workspace-tab-trailing-accessory";
import {
  buildWorkspaceTabMenuEntries,
  type WorkspaceTabMenuEntry,
  type WorkspaceTabMenuLabels,
} from "@/screens/workspace/workspace-tab-menu";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

// The trigger draws at 32pt beside its island neighbours, so only vertical slop is free.
const TAB_SWITCHER_TRIGGER_HIT_SLOP = { top: 8, bottom: 8 } as const;

function sessionLeadingEntries(
  tab: WorkspaceTabDescriptor,
  organization: SessionOrganizationController,
  setJoiningAgentId: (agentId: string) => void,
  t: TFunction,
): WorkspaceTabMenuEntry[] | undefined {
  if (tab.target.kind !== "agent" || !organization.supported) return undefined;
  const { agentId } = tab.target;
  if (groupForAgent(organization.state, agentId)) return undefined;
  const pinned = organization.state.pinned.includes(sessionKey(agentId));
  return [
    {
      kind: "item",
      key: "pin",
      label: t(
        pinned ? "workspace.sessionOrganization.unpinTab" : "workspace.sessionOrganization.pinTab",
      ),
      icon: pinned ? "pin-off" : "pin",
      testID: `${tab.tabId}-pin`,
      onSelect: () => {
        void organization.save(toggleSessionPin(organization.state, sessionKey(agentId)));
      },
    },
    {
      kind: "item",
      key: "join",
      label: t("workspace.sessionOrganization.joinGroup"),
      icon: "layers",
      testID: `${tab.tabId}-join`,
      onSelect: () => setJoiningAgentId(agentId),
    },
  ];
}

function getFallbackTabOptionLabel(
  tab: WorkspaceTabDescriptor,
  labels: {
    newTab: string;
    newAgent: string;
    setup: string;
    terminal: string;
    browser: string;
    agent: string;
    changes: string;
    files: string;
    pullRequest: string;
  },
): string {
  if (tab.target.kind === "new_tab") {
    return labels.newTab;
  }
  if (tab.target.kind === "draft") {
    return labels.newAgent;
  }
  if (tab.target.kind === "setup") {
    return labels.setup;
  }
  if (tab.target.kind === "terminal") {
    return labels.terminal;
  }
  if (tab.target.kind === "browser") {
    return labels.browser;
  }
  if (tab.target.kind === "file") {
    return tab.target.path.split("/").findLast(Boolean) ?? tab.target.path;
  }
  if (tab.target.kind === "working_diff" || tab.target.kind === "changes_tree") {
    return labels.changes;
  }
  if (tab.target.kind === "files") {
    return labels.files;
  }
  if (tab.target.kind === "pull_request") {
    return labels.pullRequest;
  }
  if (tab.target.kind === "commit_diff") {
    return tab.target.sha.slice(0, 7);
  }
  return labels.agent;
}

function getFallbackTabOptionDescription(
  tab: WorkspaceTabDescriptor,
  labels: {
    newTab: string;
    newAgent: string;
    workspaceSetup: string;
    agent: string;
    terminal: string;
    browser: string;
    changes: string;
    files: string;
    pullRequest: string;
  },
): string {
  if (tab.target.kind === "new_tab") {
    return labels.newTab;
  }
  if (tab.target.kind === "draft") {
    return labels.newAgent;
  }
  if (tab.target.kind === "setup") {
    return labels.workspaceSetup;
  }
  if (tab.target.kind === "agent") {
    return labels.agent;
  }
  if (tab.target.kind === "terminal") {
    return labels.terminal;
  }
  if (tab.target.kind === "browser") {
    return labels.browser;
  }
  if (tab.target.kind === "provider_subagent") {
    return labels.agent;
  }
  if (tab.target.kind === "commit_diff") {
    return tab.target.sha.slice(0, 7);
  }
  if (tab.target.kind === "working_diff" || tab.target.kind === "changes_tree") {
    return labels.changes;
  }
  if (tab.target.kind === "files") {
    return labels.files;
  }
  if (tab.target.kind === "pull_request") {
    return labels.pullRequest;
  }
  if (tab.target.kind === "plugin") {
    return tab.target.panelId;
  }
  return tab.target.path;
}

interface MobileWorkspaceTabSwitcherProps {
  paneId?: string;
  tabs: WorkspaceTabDescriptor[];
  activeTabKey: string;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  onSelectSwitcherTab: (key: string) => void;
  createTerminalDisabled: boolean;
  onCreateDraftTab: (input?: { paneId?: string }) => void;
  onCreateTerminal: (input?: { paneId?: string }) => void;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCopyAgentId: (agentId: string) => Promise<void> | void;
  onCopyTerminalId: (terminalId: string) => Promise<void> | void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCloseTabsAbove: (tabId: string) => Promise<void> | void;
  onCloseTabsBelow: (tabId: string) => Promise<void> | void;
  onCloseOtherTabs: (tabId: string) => Promise<void> | void;
}

function MobileWorkspaceTabOptionRow({
  presentation,
  selected,
  active,
  onPress,
  menuTestIDBase,
  fallbackLabel,
  menuEntries,
  openWith,
  fileMenu,
}: {
  presentation: WorkspaceTabPresentation;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  menuTestIDBase: string;
  fallbackLabel: string;
  menuEntries: WorkspaceTabMenuEntry[];
  openWith: FilePanelOpenWithMenu;
  fileMenu: ReactElement | null;
}) {
  const presentationLabel =
    presentation.titleState === "loading" ? fallbackLabel : presentation.label;
  const trailingAccessory = useMemo(
    () => (
      <MobileTabTrailingAccessory
        menuTestIDBase={menuTestIDBase}
        presentationLabel={presentationLabel}
        menuEntries={menuEntries}
        openWith={openWith}
        fileMenu={fileMenu}
      />
    ),
    [fileMenu, menuEntries, menuTestIDBase, openWith, presentationLabel],
  );
  return (
    <WorkspaceTabOptionRow
      presentation={presentation}
      selected={selected}
      active={active}
      onPress={onPress}
      trailingAccessory={trailingAccessory}
    />
  );
}

function MobileWorkspaceTabOption({
  tab,
  tabIndex,
  tabCount,
  normalizedServerId,
  normalizedWorkspaceId,
  selected,
  active,
  onPress,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onReloadAgent,
  onRenameTab,
  onCloseTab,
  onCloseTabsAbove,
  onCloseTabsBelow,
  onCloseOtherTabs,
  onDismissSwitcher,
  leadingEntries,
}: {
  tab: WorkspaceTabDescriptor;
  tabIndex: number;
  tabCount: number;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCopyAgentId: (agentId: string) => Promise<void> | void;
  onCopyTerminalId: (terminalId: string) => Promise<void> | void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCloseTabsAbove: (tabId: string) => Promise<void> | void;
  onCloseTabsBelow: (tabId: string) => Promise<void> | void;
  onCloseOtherTabs: (tabId: string) => Promise<void> | void;
  onDismissSwitcher: () => void;
  leadingEntries?: WorkspaceTabMenuEntry[];
}) {
  const { t } = useTranslation();
  const tabMenuLabels = useMemo<WorkspaceTabMenuLabels>(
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
  const menuTestIDBase = `workspace-tab-menu-${tab.tabId}`;
  const menuEntries = useMemo(
    () => [
      ...(leadingEntries ?? []),
      ...buildWorkspaceTabMenuEntries({
        surface: "mobile",
        tab,
        index: tabIndex,
        tabCount,
        menuTestIDBase,
        onCopyResumeCommand,
        onCopyAgentId,
        onCopyTerminalId,
        onReloadAgent,
        onRenameTab,
        onCloseTab,
        onCloseTabsBefore: onCloseTabsAbove,
        onCloseTabsAfter: onCloseTabsBelow,
        onCloseOtherTabs,
        labels: tabMenuLabels,
      }),
    ],
    [
      leadingEntries,
      tab,
      tabIndex,
      tabCount,
      menuTestIDBase,
      onCopyResumeCommand,
      onCopyAgentId,
      onCopyTerminalId,
      onReloadAgent,
      onRenameTab,
      onCloseTab,
      onCloseTabsAbove,
      onCloseTabsBelow,
      onCloseOtherTabs,
      tabMenuLabels,
    ],
  );

  const fallbackLabels = useMemo(
    () => ({
      newTab: t("workspace.tabs.actions.newTab"),
      newAgent: t("workspace.tabs.fallback.newAgent"),
      setup: t("workspace.tabs.fallback.setup"),
      terminal: t("workspace.tabs.fallback.terminal"),
      browser: t("workspace.tabs.fallback.browser"),
      agent: t("workspace.tabs.fallback.agent"),
      changes: t("panels.diff.changesLabel"),
      files: t("panels.files.label"),
      pullRequest: t("panels.pullRequest.label"),
    }),
    [t],
  );
  const fallbackLabel = getFallbackTabOptionLabel(tab, fallbackLabels);
  const openWith = useFilePanelOpenWithMenu(
    { serverId: normalizedServerId, workspaceId: normalizedWorkspaceId, tabId: tab.tabId },
    menuTestIDBase,
  );
  const fileMenu = useFileTabMenu({
    serverId: normalizedServerId,
    workspaceId: normalizedWorkspaceId,
    tab,
    testIDBase: menuTestIDBase,
    onRevealInFiles: onDismissSwitcher,
  });
  const renderPresentation = useCallback(
    (presentation: WorkspaceTabPresentation) => (
      <MobileWorkspaceTabOptionRow
        presentation={presentation}
        selected={selected}
        active={active}
        onPress={onPress}
        menuTestIDBase={menuTestIDBase}
        fallbackLabel={fallbackLabel}
        menuEntries={menuEntries}
        openWith={openWith}
        fileMenu={fileMenu}
      />
    ),
    [selected, active, onPress, menuTestIDBase, fallbackLabel, menuEntries, openWith, fileMenu],
  );

  return (
    <WorkspaceTabPresentationResolver
      tab={tab}
      serverId={normalizedServerId}
      workspaceId={normalizedWorkspaceId}
    >
      {renderPresentation}
    </WorkspaceTabPresentationResolver>
  );
}

export const MobileWorkspaceTabSwitcher = memo(function MobileWorkspaceTabSwitcher({
  tabs,
  activeTabKey,
  normalizedServerId,
  normalizedWorkspaceId,
  onSelectSwitcherTab,
  createTerminalDisabled,
  onCreateDraftTab,
  onCreateTerminal,
  paneId,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onReloadAgent,
  onRenameTab,
  onCloseTab,
  onCloseTabsAbove,
  onCloseTabsBelow,
  onCloseOtherTabs,
}: MobileWorkspaceTabSwitcherProps) {
  const { t } = useTranslation();
  const organization = useSessionOrganization(normalizedServerId, normalizedWorkspaceId);
  const [joiningAgentId, setJoiningAgentId] = useState<string | null>(null);
  const closeJoinDialog = useCallback(() => setJoiningAgentId(null), []);
  const missing = useMissingOrganizedTabs(
    organization,
    normalizedServerId,
    normalizedWorkspaceId,
    paneId,
  );
  const arranged = useMemo(
    () =>
      arrangeSessionTabs({
        tabs: [...tabs, ...missing],
        descriptor: (tab) => tab,
        activeKey: activeTabKey,
        state: organization.state,
      }),
    [activeTabKey, missing, organization.state, tabs],
  );
  const arrangedById = useMemo(
    () => new Map(arranged.map((entry) => [entry.group ? entry.key : entry.item.key, entry])),
    [arranged],
  );
  const tabFallbackLabels = useMemo(
    () => ({
      newTab: t("workspace.tabs.actions.newTab"),
      newAgent: t("workspace.tabs.fallback.newAgent"),
      setup: t("workspace.tabs.fallback.setup"),
      workspaceSetup: t("workspace.tabs.fallback.workspaceSetup"),
      terminal: t("workspace.tabs.fallback.terminal"),
      browser: t("workspace.tabs.fallback.browser"),
      agent: t("workspace.tabs.fallback.agent"),
      changes: t("panels.diff.changesLabel"),
      files: t("panels.files.label"),
      pullRequest: t("panels.pullRequest.label"),
    }),
    [t],
  );

  const tabSwitcherOptions = useMemo(
    () =>
      arranged.map(({ item: tab, group, key }) => ({
        id: group ? key : tab.key,
        label: group?.name ?? getFallbackTabOptionLabel(tab, tabFallbackLabels),
        description: group ? undefined : getFallbackTabOptionDescription(tab, tabFallbackLabels),
      })),
    [tabFallbackLabels, arranged],
  );

  const tabByKey = useMemo(() => new Map(tabs.map((tab) => [tab.key, tab])), [tabs]);
  const triggerStyle = useIconButtonChromeStyle({ size: "large" });
  // The badge stands in for a header glyph, so it outlines at the line those glyphs draw.
  const iconStrokeWidth = useIconStrokeWidth();
  const badgeStyle = useMemo(
    () => [
      styles.tabCountBadge,
      { borderWidth: iconLineWidth(iconButtonChromeGlyphSize("large"), iconStrokeWidth) },
    ],
    [iconStrokeWidth],
  );
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<View>(null);
  const tabIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    tabs.forEach((tab, index) => {
      map.set(tab.key, index);
    });
    return map;
  }, [tabs]);

  const handleOpenSwitcher = useCallback(() => {
    Keyboard.dismiss();
    setIsOpen(true);
  }, []);

  const handleNewAgent = useCallback(() => {
    setIsOpen(false);
    onCreateDraftTab({ paneId });
  }, [onCreateDraftTab, paneId]);

  const handleNewTerminal = useCallback(() => {
    setIsOpen(false);
    onCreateTerminal({ paneId });
  }, [onCreateTerminal, paneId]);

  const footer = useMemo(
    () => (
      <View style={styles.tabSwitcherFooter}>
        <SessionOrganizationButton controller={organization} />
        <Button
          testID="workspace-tab-switcher-new-agent"
          style={styles.tabSwitcherFooterButton}
          variant="secondary"
          leftIcon={SquarePen}
          onPress={handleNewAgent}
        >
          {t("workspace.header.actions.newAgent")}
        </Button>
        <Button
          testID="workspace-tab-switcher-new-terminal"
          style={styles.tabSwitcherFooterButton}
          variant="secondary"
          leftIcon={SquareTerminal}
          disabled={createTerminalDisabled}
          onPress={handleNewTerminal}
        >
          {t("workspace.header.actions.newTerminal")}
        </Button>
      </View>
    ),
    [createTerminalDisabled, handleNewAgent, handleNewTerminal, organization, t],
  );

  const dismissSwitcher = useCallback(() => setIsOpen(false), []);
  const switcherOrganization = useMemo(
    () => ({
      ...organization,
      openAgent: (id: string, targetPaneId?: string) => {
        dismissSwitcher();
        organization.openAgent(id, targetPaneId);
      },
    }),
    [dismissSwitcher, organization],
  );
  const activeEntry = arranged.find(({ item }) => item.key === activeTabKey);
  const selectedOption = activeEntry?.group ? activeEntry.key : activeTabKey;
  const selectOption = useCallback(
    (key: string) => {
      const entry = arrangedById.get(key);
      if (
        (entry?.group || entry?.item.key.startsWith("organized:")) &&
        entry.item.target.kind === "agent"
      ) {
        organization.openAgent(entry.item.target.agentId, paneId);
      } else onSelectSwitcherTab(key);
    },
    [arrangedById, onSelectSwitcherTab, organization, paneId],
  );

  const renderTabOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => {
      const entry = arrangedById.get(option.id);
      const tab = entry?.item ?? tabByKey.get(option.id);
      if (!tab) {
        return <View />;
      }
      if (entry?.group) {
        return (
          <View style={styles.organizedRow}>
            <SessionGroupChip
              group={entry.group}
              controller={switcherOrganization}
              serverId={normalizedServerId}
              paneId={paneId}
              fixed={entry.fixed}
              activeAgentId={
                activeTabKey === tab.key && tab.target.kind === "agent"
                  ? tab.target.agentId
                  : undefined
              }
              expandedWidth
            />
          </View>
        );
      }
      const tabIndex = tabIndexByKey.get(tab.key) ?? -1;
      if (tabIndex < 0 && tab.target.kind === "agent") {
        const id = tab.target.agentId;
        return (
          <View style={styles.organizedRow}>
            <ClosedSessionChip
              title={organization.agentsById.get(id)?.title ?? id.slice(0, 8)}
              fullWidth
              agentId={id}
              openAgent={switcherOrganization.openAgent}
              paneId={paneId}
            />
          </View>
        );
      }
      return (
        <View style={entry?.fixed ? styles.fixedRow : undefined}>
          {entry?.fixed ? <SessionPinIcon size={14} /> : null}
          <View style={styles.optionBody}>
            <MobileWorkspaceTabOption
              tab={tab}
              tabIndex={tabIndex}
              tabCount={tabs.length}
              normalizedServerId={normalizedServerId}
              normalizedWorkspaceId={normalizedWorkspaceId}
              selected={selected}
              active={active}
              onPress={onPress}
              onCopyResumeCommand={onCopyResumeCommand}
              onCopyAgentId={onCopyAgentId}
              onCopyTerminalId={onCopyTerminalId}
              onReloadAgent={onReloadAgent}
              onRenameTab={onRenameTab}
              onCloseTab={onCloseTab}
              onCloseTabsAbove={onCloseTabsAbove}
              onCloseTabsBelow={onCloseTabsBelow}
              onCloseOtherTabs={onCloseOtherTabs}
              onDismissSwitcher={dismissSwitcher}
              leadingEntries={sessionLeadingEntries(tab, organization, setJoiningAgentId, t)}
            />
          </View>
        </View>
      );
    },
    [
      tabByKey,
      tabIndexByKey,
      tabs.length,
      normalizedServerId,
      normalizedWorkspaceId,
      onCopyResumeCommand,
      onCopyAgentId,
      onCopyTerminalId,
      onReloadAgent,
      onRenameTab,
      onCloseTab,
      onCloseTabsAbove,
      onCloseTabsBelow,
      onCloseOtherTabs,
      dismissSwitcher,
      arrangedById,
      organization,
      paneId,
      activeTabKey,
      switcherOrganization,
      setJoiningAgentId,
      t,
    ],
  );

  return (
    <>
      <Pressable
        ref={anchorRef}
        testID="workspace-tab-switcher-trigger"
        accessibilityRole="button"
        accessibilityLabel={t("workspace.tabs.switcher.trigger", { count: tabs.length })}
        hitSlop={TAB_SWITCHER_TRIGGER_HIT_SLOP}
        style={triggerStyle}
        onPress={handleOpenSwitcher}
      >
        <View style={badgeStyle}>
          <Text style={styles.tabCountText}>{tabs.length}</Text>
        </View>
      </Pressable>

      <Combobox
        {...workspaceTabSwitcherPopoverLayout}
        options={tabSwitcherOptions}
        value={selectedOption}
        onSelect={selectOption}
        searchable={false}
        title={t("workspace.tabs.switcher.title")}
        searchPlaceholder={t("workspace.tabs.switcher.searchPlaceholder")}
        open={isOpen}
        onOpenChange={setIsOpen}
        anchorRef={anchorRef}
        renderOption={renderTabOption}
        footer={footer}
      />
      <SessionJoinDialog
        controller={organization}
        agentId={joiningAgentId}
        onClose={closeJoinDialog}
      />
    </>
  );
});

const styles = StyleSheet.create((theme) => ({
  organizedRow: { paddingHorizontal: theme.spacing[4], paddingVertical: theme.spacing[1] },
  fixedRow: { flexDirection: "row", alignItems: "center", paddingLeft: theme.spacing[4] },
  optionBody: { flex: 1, minWidth: 0 },
  tabSwitcherFooter: {
    flexDirection: "row",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[3],
  },
  tabSwitcherFooterButton: {
    flex: 1,
  },
  // Sized like the header glyphs beside it; its outline width comes from their stroke.
  tabCountBadge: {
    minWidth: 16,
    height: 16,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.sm,
    borderColor: theme.colors.foregroundMuted,
  },
  // Android pads text above the ascender by default, which pushes the digit below center.
  tabCountText: {
    fontSize: 10,
    lineHeight: 12,
    includeFontPadding: false,
    textAlign: "center",
    textAlignVertical: "center",
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
}));
