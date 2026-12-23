import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { View, type PointerEvent as RNPointerEvent } from "react-native";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { DraggableListDragHandleProps } from "@/components/draggable-list.types";
import { isWeb } from "@/constants/platform";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import {
  clampWorkspaceTabLiveWidth,
  stepWorkspaceTabWidth,
  WORKSPACE_TAB_WIDTH_MANUAL_MAX,
  workspaceTabManualWidth,
  workspaceTabWidthAfterResize,
  workspaceTabWidthMode,
  type WorkspaceTabWidthMode,
  type WorkspaceTabWidthPreference,
} from "@/workspace-tabs/tab-widths";
import { workspaceTabWidthHint, workspaceTabWidthReadout } from "@/workspace-tabs/tab-width-i18n";
import type { WorkspaceTabWidthController } from "@/workspace-tabs/tab-width-store";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Layers from "lucide-react-native/icons/layers";
import Pencil from "lucide-react-native/icons/pencil";
import Pin from "lucide-react-native/icons/pin";
import PinOff from "lucide-react-native/icons/pin-off";
import Ungroup from "lucide-react-native/icons/ungroup";
import { AppearanceText as Text } from "@/appearance/text";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { FormTextInput } from "@/components/ui/form-field";
import { useProviderIcon } from "@/components/provider-icons";
import { StatusIcon } from "@/components/status-icon";
import { StatusRing } from "@/components/status-ring";
import { STATUS_RING_FRAME_SIZE } from "@/components/status-ring/geometry";
import { getStatusBucketLabel } from "@/hooks/sidebar-status-view-model";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import {
  groupKey,
  matchesSessionGroupQuery,
  moveSessionItem,
  sessionKey,
  toggleSessionPin,
  writeSessionGroup,
  type SessionGroup,
} from "./session-organization";
import {
  useSessionGroupStatuses,
  type SessionOrganizationController,
} from "./use-session-organization";

const TAB_WIDTH_KEYBOARD_STEP = 4;
const TAB_WIDTH_KEYBOARD_STEP_LARGE = 32;

interface TabWidthResizeGripProps {
  name: string;
  width: number;
  minWidth: number;
  naturalFullWidth: number;
  preference: WorkspaceTabWidthPreference | undefined;
  testID: string;
  onLiveWidth: (width: number | null) => void;
  onCommit: (preference: WorkspaceTabWidthPreference | null) => void;
}

export function TabWidthResizeGrip({
  name,
  width,
  minWidth,
  naturalFullWidth,
  preference,
  testID,
  onLiveWidth,
  onCommit,
}: TabWidthResizeGripProps) {
  const { t } = useTranslation();
  const { finePointer } = usePointerCapabilities();
  const drag = useRef<{ startX: number; startWidth: number; moved: boolean } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [resizing, setResizing] = useState(false);
  const latestWidth = useRef(width);
  if (!drag.current) latestWidth.current = width;
  const label = t("workspace.tabs.menu.resizeHandle", { name });
  const maxWidth =
    preference === "full"
      ? naturalFullWidth
      : Math.min(naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX);
  const accessibilityValue = useMemo(
    () => ({ min: minWidth, max: maxWidth, now: width }),
    [maxWidth, minWidth, width],
  );
  const clampLive = useCallback(
    (candidate: number) =>
      clampWorkspaceTabLiveWidth(candidate, minWidth, naturalFullWidth, preference),
    [minWidth, naturalFullWidth, preference],
  );

  const finishDrag = useCallback(
    (commit: boolean) => {
      const current = drag.current;
      if (!current) return;
      drag.current = null;
      setResizing(false);
      onLiveWidth(null);
      if (commit && current.moved) {
        onCommit(workspaceTabWidthAfterResize(latestWidth.current, naturalFullWidth, minWidth));
      }
    },
    [minWidth, naturalFullWidth, onCommit, onLiveWidth],
  );

  useEffect(() => {
    if (!isWeb) return;
    function handleMove(event: PointerEvent) {
      if (!drag.current) return;
      const delta = event.clientX - drag.current.startX;
      if (Math.abs(delta) < 3) return;
      drag.current.moved = true;
      const next = clampLive(drag.current.startWidth + delta);
      latestWidth.current = next;
      onLiveWidth(next);
    }
    function handleUp() {
      finishDrag(true);
    }
    function handleCancel() {
      finishDrag(false);
    }
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
    };
  }, [clampLive, finishDrag, onLiveWidth]);

  const handlePointerDown = useCallback(
    (event: RNPointerEvent) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      const native = event.nativeEvent;
      if (native.pointerType === "touch") return;
      const target = event.currentTarget as unknown as HTMLElement | null;
      try {
        target?.setPointerCapture?.(native.pointerId);
      } catch {
        // Synthetic pointer events have no active capture target.
      }
      drag.current = { startX: native.clientX, startWidth: width, moved: false };
      setResizing(true);
    },
    [width],
  );
  const handlePointerUp = useCallback(() => finishDrag(true), [finishDrag]);
  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);

  const gripRef = useRef<View>(null);
  useEffect(() => {
    if (!isWeb) return;
    const node = gripRef.current as unknown as HTMLElement | null;
    if (!node) return;
    function handleDoubleClick(event: MouseEvent) {
      event.preventDefault();
      event.stopPropagation();
      onCommit(preference === "full" ? null : "full");
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? TAB_WIDTH_KEYBOARD_STEP_LARGE : TAB_WIDTH_KEYBOARD_STEP;
      const delta = event.key === "ArrowRight" ? step : -step;
      if (preference === "full" && delta > 0) return;
      onCommit(
        stepWorkspaceTabWidth({
          width,
          delta,
          minWidth,
          naturalFullWidth,
          preference,
        }),
      );
    }
    function handleFocus() {
      setHovered(true);
    }
    function handleBlur() {
      setHovered(false);
    }
    node.addEventListener("dblclick", handleDoubleClick);
    node.addEventListener("keydown", handleKeyDown);
    node.addEventListener("focus", handleFocus);
    node.addEventListener("blur", handleBlur);
    return () => {
      node.removeEventListener("dblclick", handleDoubleClick);
      node.removeEventListener("keydown", handleKeyDown);
      node.removeEventListener("focus", handleFocus);
      node.removeEventListener("blur", handleBlur);
    };
  }, [minWidth, naturalFullWidth, onCommit, preference, width]);

  if (!isWeb || !finePointer) return null;

  return (
    <View
      ref={gripRef}
      testID={testID}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityHint={t("workspace.tabs.menu.widthResizeHint", {
        max: WORKSPACE_TAB_WIDTH_MANUAL_MAX,
      })}
      accessibilityValue={accessibilityValue}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerEnter={handleHoverIn}
      onPointerLeave={handleHoverOut}
      style={styles.resizeGrip}
    >
      <View
        pointerEvents="none"
        style={[styles.resizeGripLine, hovered || resizing ? styles.resizeGripLineVisible : null]}
      />
    </View>
  );
}

const GroupIcon = withUnistyles(Layers, (theme) => ({ color: theme.colors.foregroundMuted }));
const Chevron = withUnistyles(ChevronDown, (theme) => ({ color: theme.colors.foregroundMuted }));
const MenuPencil = withUnistyles(Pencil, (theme) => ({ color: theme.colors.foregroundMuted }));
const MenuUngroup = withUnistyles(Ungroup, (theme) => ({ color: theme.colors.foregroundMuted }));
const MENU_PENCIL_ICON = <MenuPencil size={16} />;
const MENU_UNGROUP_ICON = <MenuUngroup size={16} />;
const noSelect = () => {};
const noOptions: [] = [];
const GROUP_COUNT_DIGIT_WIDTH = 8;
const GROUP_COUNT_GAP = 4;

export function sessionGroupStatusWidth(memberCount: number): number {
  return (
    STATUS_RING_FRAME_SIZE + GROUP_COUNT_GAP + String(memberCount).length * GROUP_COUNT_DIGIT_WIDTH
  );
}
export const SessionPinIcon = withUnistyles(Pin, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

export function ClosedSessionChip({
  title,
  agentId,
  openAgent,
  paneId,
  width,
  fullWidth,
}: {
  title: string;
  agentId: string;
  openAgent: SessionOrganizationController["openAgent"];
  paneId?: string;
  width?: number;
  fullWidth?: boolean;
}) {
  const onPress = useCallback(() => openAgent(agentId, paneId), [agentId, openAgent, paneId]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={[
        styles.group,
        styles.closedSession,
        fullWidth && styles.expandedGroup,
        width ? { width } : null,
      ]}
    >
      <SessionPinIcon size={14} />
      <Text style={styles.label} numberOfLines={1}>
        {title}
      </Text>
    </Pressable>
  );
}

function GroupMemberOption({
  option,
  selected,
  active,
  onPress,
  onRename,
  serverId,
  provider,
  bucket,
}: {
  option: ComboboxOption;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  onRename: (id: string, title: string) => void;
  serverId: string;
  provider: string;
  bucket: SidebarStateBucket | null;
}) {
  const { t } = useTranslation();
  const Icon = useProviderIcon(provider, serverId);
  const status = bucket && bucket !== "done" ? getStatusBucketLabel(bucket, t) : null;
  const statusIcon = useMemo(
    () => (
      <StatusIcon statusBucket={bucket} backdrop={active ? "surfaceSelected" : "surface1"}>
        <Icon size={14} color={styles.muted.color} />
      </StatusIcon>
    ),
    [Icon, active, bucket],
  );
  const statusText = useMemo(
    () =>
      status ? (
        <Text numberOfLines={1} style={styles.memberStatus}>
          {status}
        </Text>
      ) : undefined,
    [status],
  );
  const rename = useCallback(
    () => onRename(option.id, option.label),
    [onRename, option.id, option.label],
  );
  return (
    <ContextMenu>
      <ComboboxItem
        label={option.label}
        accessibilityLabel={status ? `${option.label}, ${status}` : undefined}
        leadingSlot={statusIcon}
        trailingSlot={statusText}
        testID={`session-group-member-${option.id}`}
        selected={selected}
        active={active}
        onPress={onPress}
        pressableComponent={ContextMenuTrigger}
      />
      <ContextMenuContent>
        <ContextMenuItem leading={MENU_PENCIL_ICON} onSelect={rename}>
          {t("workspace.tabs.menu.rename")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function SessionGroupDialogs({
  anchor,
  open,
  onOpenChange,
  options,
  selected,
  onSelect,
  renderOption,
  groupName,
  archivedFooter,
  renamingGroup,
  renameTarget,
  onCloseRename,
  onSubmitRename,
}: {
  anchor: RefObject<View | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: ComboboxOption[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  renderOption: (props: {
    option: ComboboxOption;
    selected: boolean;
    active: boolean;
    onPress: () => void;
  }) => ReactElement;
  groupName: string;
  archivedFooter: ReactNode;
  renamingGroup: boolean;
  renameTarget: { id: string; title: string } | null;
  onCloseRename: () => void;
  onSubmitRename: (name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Combobox
        anchorRef={anchor}
        open={open}
        onOpenChange={onOpenChange}
        options={options}
        value={selected ?? ""}
        onSelect={onSelect}
        renderOption={renderOption}
        searchable
        desktopMinWidth={250}
        title={groupName}
        searchPlaceholder={t("workspace.sessionOrganization.searchGroup")}
        footer={archivedFooter}
      />
      <AdaptiveRenameModal
        visible={renamingGroup || renameTarget !== null}
        title={
          renamingGroup
            ? t("workspace.sessionOrganization.renameGroup")
            : t("workspace.tabs.menu.renameAgent")
        }
        initialValue={renamingGroup ? groupName : (renameTarget?.title ?? "")}
        onClose={onCloseRename}
        onSubmit={onSubmitRename}
      />
    </>
  );
}

function SessionGroupRunningCount({
  groupId,
  memberCount,
  runningCount,
}: {
  groupId: string;
  memberCount: number;
  runningCount: number;
}) {
  const countStyle = useMemo(
    () => [styles.runningCount, { width: sessionGroupStatusWidth(memberCount) }],
    [memberCount],
  );
  return (
    <View style={countStyle} aria-hidden testID={`session-group-running-${groupId}`}>
      {runningCount > 0 ? (
        <>
          <StatusRing />
          <Text numberOfLines={1} style={styles.runningNumber}>
            {runningCount}
          </Text>
        </>
      ) : null}
    </View>
  );
}

function useSessionGroupWidthActions(input: {
  groupId: string;
  width?: number;
  minWidth?: number;
  naturalFullWidth?: number;
  widthController?: WorkspaceTabWidthController;
}) {
  const { groupId, width, minWidth, naturalFullWidth, widthController } = input;
  const widthKey = groupKey(groupId);
  const preference = widthController?.widths[widthKey];
  const resolvedMinWidth = minWidth ?? 66;
  const resolvedNaturalFullWidth = naturalFullWidth ?? width ?? resolvedMinWidth;
  const resolvedWidth = width ?? resolvedNaturalFullWidth;
  const mode = workspaceTabWidthMode(preference);
  const canShorten = Boolean(widthController) && resolvedWidth > resolvedMinWidth;
  const canLengthen =
    Boolean(widthController) &&
    mode !== "full" &&
    resolvedWidth < Math.min(resolvedNaturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX);
  const setGroupWidth = useCallback(
    (next: WorkspaceTabWidthPreference | null) => {
      widthController?.setWidth(widthKey, next);
    },
    [widthController, widthKey],
  );
  const stepGroupWidth = useCallback(
    (delta: number) => {
      if (!widthController) return;
      setGroupWidth(
        stepWorkspaceTabWidth({
          width: resolvedWidth,
          delta,
          minWidth: resolvedMinWidth,
          naturalFullWidth: resolvedNaturalFullWidth,
          preference,
        }),
      );
    },
    [
      preference,
      resolvedMinWidth,
      resolvedNaturalFullWidth,
      resolvedWidth,
      setGroupWidth,
      widthController,
    ],
  );
  const shortenGroup = useCallback(() => stepGroupWidth(-32), [stepGroupWidth]);
  const lengthenGroup = useCallback(() => stepGroupWidth(32), [stepGroupWidth]);
  const selectManualGroupWidth = useCallback(() => {
    if (!widthController) return;
    setGroupWidth(
      typeof preference === "number"
        ? preference
        : workspaceTabManualWidth(resolvedNaturalFullWidth, resolvedMinWidth),
    );
  }, [preference, resolvedMinWidth, resolvedNaturalFullWidth, setGroupWidth, widthController]);
  const showFullGroup = useCallback(() => setGroupWidth("full"), [setGroupWidth]);
  const resetGroupWidth = useCallback(() => setGroupWidth(null), [setGroupWidth]);
  return {
    preference,
    mode,
    resolvedMinWidth,
    resolvedNaturalFullWidth,
    resolvedWidth,
    canShorten,
    canLengthen,
    shortenGroup,
    lengthenGroup,
    selectManualGroupWidth,
    showFullGroup,
    resetGroupWidth,
    commitGroupWidth: setGroupWidth,
  };
}

function SessionGroupMenuItems({
  groupName,
  mode,
  widthReadout,
  widthHint,
  canShorten,
  canLengthen,
  showWidthActions,
  onRename,
  onDissolve,
  onMoveEarlier,
  onMoveLater,
  canMoveEarlier,
  canMoveLater,
  onShorten,
  onLengthen,
  onSelectManual,
  onShowFull,
  onResetWidth,
}: {
  groupName: string;
  mode: WorkspaceTabWidthMode;
  widthReadout: string;
  widthHint: string;
  canShorten: boolean;
  canLengthen: boolean;
  showWidthActions: boolean;
  onRename: () => void;
  onDissolve: () => void;
  onMoveEarlier?: () => void;
  onMoveLater?: () => void;
  canMoveEarlier?: boolean;
  canMoveLater?: boolean;
  onShorten: () => void;
  onLengthen: () => void;
  onSelectManual: () => void;
  onShowFull: () => void;
  onResetWidth: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ContextMenuContent>
      <ContextMenuItem leading={MENU_PENCIL_ICON} onSelect={onRename}>
        {t("workspace.sessionOrganization.renameGroup")}
      </ContextMenuItem>
      <ContextMenuItem leading={MENU_UNGROUP_ICON} onSelect={onDissolve}>
        {t("workspace.sessionOrganization.dissolve")}
      </ContextMenuItem>
      {onMoveEarlier ? (
        <ContextMenuItem disabled={!canMoveEarlier} onSelect={onMoveEarlier}>
          {t("workspace.sessionOrganization.moveEarlier", { name: groupName })}
        </ContextMenuItem>
      ) : null}
      {onMoveLater ? (
        <ContextMenuItem disabled={!canMoveLater} onSelect={onMoveLater}>
          {t("workspace.sessionOrganization.moveLater", { name: groupName })}
        </ContextMenuItem>
      ) : null}
      {showWidthActions ? (
        <>
          <ContextMenuLabel>{widthReadout}</ContextMenuLabel>
          <ContextMenuLabel>{widthHint}</ContextMenuLabel>
          <ContextMenuItem selected={mode === "auto"} onSelect={onResetWidth}>
            {t("workspace.tabs.menu.widthAuto")}
          </ContextMenuItem>
          <ContextMenuItem selected={mode === "manual"} onSelect={onSelectManual}>
            {t("workspace.tabs.menu.widthManual", { max: WORKSPACE_TAB_WIDTH_MANUAL_MAX })}
          </ContextMenuItem>
          <ContextMenuItem selected={mode === "full"} onSelect={onShowFull}>
            {t("workspace.tabs.menu.widthFull")}
          </ContextMenuItem>
          <ContextMenuItem disabled={!canShorten} onSelect={onShorten}>
            {t("workspace.tabs.menu.shorten")}
          </ContextMenuItem>
          <ContextMenuItem disabled={!canLengthen} onSelect={onLengthen}>
            {t("workspace.tabs.menu.lengthen")}
          </ContextMenuItem>
        </>
      ) : null}
    </ContextMenuContent>
  );
}

function sessionGroupChipStyle(input: {
  active: boolean;
  expandedWidth: boolean | undefined;
  width: number | undefined;
  showResizeGrip: boolean;
}) {
  return [
    styles.group,
    input.active && styles.active,
    input.expandedWidth && styles.expandedGroup,
    input.width ? { width: input.width, minWidth: input.width, maxWidth: input.width } : null,
    input.showResizeGrip ? styles.groupResizable : null,
  ];
}

function SessionGroupResizeGrip({
  show,
  groupName,
  groupId,
  width,
  minWidth,
  naturalFullWidth,
  preference,
  onLiveWidth,
  onCommit,
}: {
  show: boolean;
  groupName: string;
  groupId: string;
  width: number;
  minWidth: number;
  naturalFullWidth: number;
  preference: WorkspaceTabWidthPreference | undefined;
  onLiveWidth: ((width: number | null) => void) | undefined;
  onCommit: (preference: WorkspaceTabWidthPreference | null) => void;
}) {
  if (!show || !onLiveWidth) return null;
  return (
    <TabWidthResizeGrip
      name={groupName}
      width={width}
      minWidth={minWidth}
      naturalFullWidth={naturalFullWidth}
      preference={preference}
      testID={`session-group-resize-${groupId}`}
      onLiveWidth={onLiveWidth}
      onCommit={onCommit}
    />
  );
}

export function SessionGroupChip({
  group,
  controller,
  serverId,
  paneId,
  activeAgentId,
  fixed,
  width,
  expandedWidth,
  dragHandleProps,
  widthController,
  minWidth,
  naturalFullWidth,
  onLiveWidth,
  onMoveEarlier,
  onMoveLater,
  canMoveEarlier,
  canMoveLater,
}: {
  group: SessionGroup;
  controller: SessionOrganizationController;
  serverId: string;
  paneId?: string;
  activeAgentId?: string;
  fixed: boolean;
  width?: number;
  expandedWidth?: boolean;
  dragHandleProps?: DraggableListDragHandleProps;
  widthController?: WorkspaceTabWidthController;
  minWidth?: number;
  naturalFullWidth?: number;
  onLiveWidth?: (width: number | null) => void;
  onMoveEarlier?: () => void;
  onMoveLater?: () => void;
  canMoveEarlier?: boolean;
  canMoveLater?: boolean;
}) {
  const { t } = useTranslation();
  const { finePointer } = usePointerCapabilities();
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [lastAgentId, setLastAgentId] = useState<string>();
  const { agentsById } = controller;
  const { options, memberIds } = useMemo(() => {
    const ids = [...new Set(group.members)].filter((id) => agentsById.has(id));
    return {
      memberIds: ids,
      options: ids.map((id) => ({
        id,
        label: agentsById.get(id)!.title,
        searchText: id.slice(0, 8),
      })),
    };
  }, [agentsById, group.members]);
  const statuses = useSessionGroupStatuses(serverId, memberIds);
  const statusById = useMemo(() => new Map(statuses.map((item) => [item.id, item])), [statuses]);
  const runningCount = statuses.filter(({ bucket }) => bucket === "running").length;
  const groupSummary = t("workspace.sessionOrganization.groupSummary", {
    group: t("workspace.sessionOrganization.openGroup", { name: group.name }),
    count: options.length,
    running: runningCount,
  });
  const selected =
    activeAgentId ?? (options.some(({ id }) => id === lastAgentId) ? lastAgentId : options[0]?.id);
  const select = useCallback(
    (id: string) => {
      setLastAgentId(id);
      setOpen(false);
      controller.openAgent(id, paneId);
    },
    [controller, paneId],
  );
  const openGroup = useCallback(() => setOpen(true), []);
  const activateGroup = useCallback(
    () => (selected ? select(selected) : openGroup()),
    [openGroup, select, selected],
  );
  const expanded = useMemo(() => ({ expanded: open }), [open]);
  const hiddenArchived = group.members.length - options.length;
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState(false);
  const renameMember = useCallback((id: string, title: string) => {
    setOpen(false);
    setRenameTarget({ id, title });
  }, []);
  const renderOption = useCallback(
    (props: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => {
      const status = statusById.get(props.option.id);
      return (
        <GroupMemberOption
          {...props}
          onRename={renameMember}
          serverId={serverId}
          provider={status?.provider ?? "codex"}
          bucket={status?.bucket ?? null}
        />
      );
    },
    [renameMember, serverId, statusById],
  );
  const submitRename = useCallback(
    async (name: string) => {
      if (renamingGroup) {
        if (!(await controller.renameGroup(group.id, name.trim()))) {
          throw new Error(t("common.errors.unableToSave"));
        }
        return;
      }
      if (!renameTarget || !(await controller.renameAgent(renameTarget.id, name))) {
        throw new Error(t("common.errors.unableToSave"));
      }
    },
    [controller, group.id, renameTarget, renamingGroup, t],
  );
  const stopArrowPress = useCallback((event: { stopPropagation?: () => void }) => {
    event.stopPropagation?.();
  }, []);
  const renameGroup = useCallback(() => setRenamingGroup(true), []);
  const dissolveGroup = useCallback(() => {
    void controller.dissolveGroup(group.id);
  }, [controller, group.id]);
  const closeRename = useCallback(() => {
    setRenamingGroup(false);
    setRenameTarget(null);
  }, []);
  const archivedFooter = useMemo(
    () =>
      hiddenArchived > 0 ? (
        <Text style={styles.hint}>
          {t("workspace.sessionOrganization.hiddenArchived", { count: hiddenArchived })}
        </Text>
      ) : null,
    [hiddenArchived, t],
  );
  const {
    preference,
    mode,
    resolvedMinWidth,
    resolvedNaturalFullWidth,
    resolvedWidth,
    canShorten,
    canLengthen,
    shortenGroup,
    lengthenGroup,
    selectManualGroupWidth,
    showFullGroup,
    resetGroupWidth,
    commitGroupWidth,
  } = useSessionGroupWidthActions({
    groupId: group.id,
    width,
    minWidth,
    naturalFullWidth,
    widthController,
  });
  const widthReadout = workspaceTabWidthReadout(mode, resolvedWidth, t);
  const widthHint = workspaceTabWidthHint(mode, t);
  const showResizeGrip =
    isWeb && finePointer && Boolean(widthController && onLiveWidth && width && !expandedWidth);
  return (
    <View
      ref={anchor}
      style={sessionGroupChipStyle({
        active: Boolean(activeAgentId),
        expandedWidth,
        width,
        showResizeGrip,
      })}
    >
      <ContextMenu>
        <ContextMenuTrigger
          {...(dragHandleProps?.attributes as object | undefined)}
          {...(dragHandleProps?.listeners as object | undefined)}
          triggerRef={dragHandleProps?.setActivatorNodeRef as unknown as undefined}
          accessibilityRole="button"
          accessibilityLabel={
            dragHandleProps ? t("workspace.tabs.menu.dragGroup", { name: group.name }) : group.name
          }
          onPress={activateGroup}
          style={styles.groupLabel}
        >
          {fixed ? <SessionPinIcon size={14} /> : <GroupIcon size={14} />}
          <Text style={styles.label} numberOfLines={expandedWidth ? 2 : 1}>
            {group.name}
          </Text>
        </ContextMenuTrigger>
        <SessionGroupMenuItems
          groupName={group.name}
          mode={mode}
          widthReadout={widthReadout}
          widthHint={widthHint}
          canShorten={canShorten}
          canLengthen={canLengthen}
          showWidthActions={Boolean(widthController)}
          onRename={renameGroup}
          onDissolve={dissolveGroup}
          onMoveEarlier={onMoveEarlier}
          onMoveLater={onMoveLater}
          canMoveEarlier={canMoveEarlier}
          canMoveLater={canMoveLater}
          onShorten={shortenGroup}
          onLengthen={lengthenGroup}
          onSelectManual={selectManualGroupWidth}
          onShowFull={showFullGroup}
          onResetWidth={resetGroupWidth}
        />
      </ContextMenu>
      <SessionGroupRunningCount
        groupId={group.id}
        memberCount={options.length}
        runningCount={runningCount}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={groupSummary}
        accessibilityState={expanded}
        onPress={openGroup}
        onPressIn={stopArrowPress}
        style={styles.arrow}
      >
        <Text style={styles.groupTotal}>{options.length}</Text>
        <Chevron size={14} />
      </Pressable>
      <SessionGroupResizeGrip
        show={showResizeGrip}
        groupName={group.name}
        groupId={group.id}
        width={resolvedWidth}
        minWidth={resolvedMinWidth}
        naturalFullWidth={resolvedNaturalFullWidth}
        preference={preference}
        onLiveWidth={onLiveWidth}
        onCommit={commitGroupWidth}
      />
      <SessionGroupDialogs
        anchor={anchor}
        open={open}
        onOpenChange={setOpen}
        options={options}
        selected={selected}
        onSelect={select}
        renderOption={renderOption}
        groupName={group.name}
        archivedFooter={archivedFooter}
        renamingGroup={renamingGroup}
        renameTarget={renameTarget}
        onCloseRename={closeRename}
        onSubmitRename={submitRename}
      />
    </View>
  );
}

type ManagePage = { kind: "overview" } | { kind: "group"; id?: string };

export interface ActiveTabWidthControl {
  name: string;
  width: number;
  minWidth: number;
  naturalFullWidth: number;
  preference: WorkspaceTabWidthPreference | undefined;
  setWidth: (preference: WorkspaceTabWidthPreference | null) => void;
}

export function SessionOrganizationButton({
  controller,
  onResetTabWidths,
  activeTabWidth,
}: {
  controller: SessionOrganizationController;
  onResetTabWidths?: () => void;
  activeTabWidth?: ActiveTabWidthControl;
}) {
  const { t } = useTranslation();
  const label = t("workspace.sessionOrganization.manage");
  const anchor = useRef<View>(null);
  const [page, setPage] = useState<ManagePage | null>(null);
  const showOverview = useCallback(() => setPage({ kind: "overview" }), []);
  const editGroup = useCallback((id?: string) => setPage({ kind: "group", id }), []);
  const onOpenChange = useCallback((open: boolean) => {
    if (!open) setPage(null);
  }, []);
  if (!controller.supported) return null;
  return (
    <View ref={anchor}>
      <Button
        variant="ghost"
        size="sm"
        leftIcon={Ellipsis}
        accessibilityLabel={label}
        onPress={showOverview}
        testID="workspace-manage-sessions"
      />
      <Combobox
        anchorRef={anchor}
        open={page !== null}
        onOpenChange={onOpenChange}
        options={noOptions}
        value=""
        onSelect={noSelect}
        title={label}
        desktopMinWidth={310}
      >
        {page?.kind === "overview" ? (
          <SessionOrganizationOverview
            controller={controller}
            edit={editGroup}
            onResetTabWidths={onResetTabWidths}
            activeTabWidth={activeTabWidth}
          />
        ) : null}
        {page?.kind === "group" ? (
          <SessionGroupEditor
            key={page.id ?? "new"}
            controller={controller}
            group={controller.state.groups.find((group) => group.id === page.id)}
            back={showOverview}
          />
        ) : null}
      </Combobox>
    </View>
  );
}

function SessionOrganizationOverview({
  controller,
  edit,
  onResetTabWidths,
  activeTabWidth,
}: {
  controller: SessionOrganizationController;
  edit: (id?: string) => void;
  onResetTabWidths?: () => void;
  activeTabWidth?: ActiveTabWidthControl;
}) {
  const { t } = useTranslation();
  const { state, agents, repairRequired } = controller;
  const grouped = new Set(state.groups.flatMap(({ members }) => members));
  const items = [
    ...state.groups.map((group) => ({
      key: groupKey(group.id),
      name: group.name,
      groupId: group.id,
    })),
    ...agents
      .filter(({ id }) => !grouped.has(id))
      .map(({ id, title }) => ({ key: sessionKey(id), name: title, groupId: undefined })),
  ];
  items.sort(
    (a, b) =>
      (state.pinned.includes(a.key) ? state.pinned.indexOf(a.key) : Infinity) -
      (state.pinned.includes(b.key) ? state.pinned.indexOf(b.key) : Infinity),
  );
  const createGroup = useCallback(() => edit(), [edit]);
  return (
    <View style={styles.body}>
      <Text style={styles.sectionTitle}>{t("workspace.sessionOrganization.overviewTitle")}</Text>
      <Text style={styles.hint}>{t("workspace.sessionOrganization.overviewDescription")}</Text>
      {repairRequired ? (
        <View
          style={styles.repairNotice}
          accessibilityRole="alert"
          testID="session-organization-repair-notice"
        >
          <Text style={styles.repairTitle}>{t("workspace.sessionOrganization.repairTitle")}</Text>
          <Text style={styles.repairDescription}>
            {t("workspace.sessionOrganization.repairDescription")}
          </Text>
        </View>
      ) : null}
      {activeTabWidth ? <ActiveTabWidthPanel control={activeTabWidth} /> : null}
      <Button
        variant="secondary"
        size="sm"
        leftIcon={Layers}
        disabled={repairRequired}
        onPress={createGroup}
      >
        {t("workspace.sessionOrganization.newGroup")}
      </Button>
      {onResetTabWidths ? (
        <Button variant="ghost" size="sm" onPress={onResetTabWidths}>
          {t("workspace.sessionOrganization.resetTabWidths")}
        </Button>
      ) : null}
      {items.length === 0 && !repairRequired ? (
        <Text style={styles.hint}>{t("workspace.sessionOrganization.noOrganizableSessions")}</Text>
      ) : null}
      {items.map(({ key, name, groupId }) => (
        <OrganizationRow
          key={key}
          itemKey={key}
          name={name}
          groupId={groupId}
          controller={controller}
          edit={edit}
        />
      ))}
    </View>
  );
}

function WidthModeButton({
  selected,
  label,
  testID,
  onPress,
}: {
  selected: boolean;
  label: string;
  testID: string;
  onPress: () => void;
}) {
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  return (
    <Button
      size="sm"
      variant={selected ? "secondary" : "ghost"}
      accessibilityState={accessibilityState}
      aria-pressed={selected}
      onPress={onPress}
      testID={testID}
    >
      {label}
    </Button>
  );
}

function ActiveTabWidthPanel({ control }: { control: ActiveTabWidthControl }) {
  const { t } = useTranslation();
  const mode = workspaceTabWidthMode(control.preference);
  const readout = workspaceTabWidthReadout(mode, control.width, t);
  const hint = workspaceTabWidthHint(mode, t);
  const canShorten = control.width > control.minWidth;
  const canLengthen =
    mode !== "full" &&
    control.width < Math.min(control.naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX);
  const step = useCallback(
    (delta: number) => {
      control.setWidth(
        stepWorkspaceTabWidth({
          width: control.width,
          delta,
          minWidth: control.minWidth,
          naturalFullWidth: control.naturalFullWidth,
          preference: control.preference,
        }),
      );
    },
    [control],
  );
  const selectAuto = useCallback(() => control.setWidth(null), [control]);
  const selectFull = useCallback(() => control.setWidth("full"), [control]);
  const selectManual = useCallback(() => {
    control.setWidth(
      typeof control.preference === "number"
        ? control.preference
        : workspaceTabManualWidth(control.naturalFullWidth, control.minWidth),
    );
  }, [control]);
  const shorten = useCallback(() => step(-32), [step]);
  const lengthen = useCallback(() => step(32), [step]);
  return (
    <View style={styles.widthPanel} testID="session-organization-width-panel">
      <Text style={styles.sectionTitle}>{t("workspace.tabs.menu.widthTitle")}</Text>
      <Text style={styles.widthReadout} testID="session-organization-width-readout">
        {readout}
      </Text>
      <View style={styles.widthModeRow} accessibilityRole="radiogroup">
        <WidthModeButton
          selected={mode === "auto"}
          label={t("workspace.tabs.menu.widthAuto")}
          onPress={selectAuto}
          testID="session-organization-width-auto"
        />
        <WidthModeButton
          selected={mode === "manual"}
          label={t("workspace.tabs.menu.widthManualShort", {
            max: WORKSPACE_TAB_WIDTH_MANUAL_MAX,
          })}
          onPress={selectManual}
          testID="session-organization-width-manual"
        />
        <WidthModeButton
          selected={mode === "full"}
          label={t("workspace.tabs.menu.widthFull")}
          onPress={selectFull}
          testID="session-organization-width-full"
        />
      </View>
      <Text style={styles.hint} testID="session-organization-width-hint">
        {hint}
      </Text>
      {mode === "manual" ? (
        <View style={styles.widthStepRow}>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canShorten}
            onPress={shorten}
            testID="session-organization-width-shorten"
          >
            {t("workspace.tabs.menu.shorten")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canLengthen}
            onPress={lengthen}
            testID="session-organization-width-lengthen"
          >
            {t("workspace.tabs.menu.lengthen")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

function OrganizationRow({
  itemKey,
  name,
  groupId,
  controller,
  edit,
}: {
  itemKey: string;
  name: string;
  groupId?: string;
  controller: SessionOrganizationController;
  edit: (id?: string) => void;
}) {
  const { t } = useTranslation();
  const { state, pending, repairRequired, save } = controller;
  const index = state.pinned.indexOf(itemKey);
  const editSelected = useCallback(() => edit(groupId), [edit, groupId]);
  const moveEarlier = useCallback(
    () =>
      void save((current) => ({
        ...current,
        pinned: moveSessionItem(current.pinned, itemKey, -1),
      })),
    [itemKey, save],
  );
  const moveLater = useCallback(
    () =>
      void save((current) => ({
        ...current,
        pinned: moveSessionItem(current.pinned, itemKey, 1),
      })),
    [itemKey, save],
  );
  const togglePin = useCallback(
    () => void save((current) => toggleSessionPin(current, itemKey)),
    [itemKey, save],
  );
  return (
    <View style={styles.row}>
      <Pressable
        disabled={!groupId || pending || repairRequired}
        onPress={editSelected}
        style={styles.rowName}
      >
        <Text style={styles.label} numberOfLines={1}>
          {name}
        </Text>
      </Pressable>
      {index >= 0 ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={ArrowUp}
            accessibilityLabel={t("workspace.sessionOrganization.moveEarlier", { name })}
            disabled={repairRequired || index === 0}
            onPress={moveEarlier}
          />
          <Button
            size="sm"
            variant="ghost"
            leftIcon={ArrowDown}
            accessibilityLabel={t("workspace.sessionOrganization.moveLater", { name })}
            disabled={repairRequired || index === state.pinned.length - 1}
            onPress={moveLater}
          />
        </>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        leftIcon={index >= 0 ? PinOff : Pin}
        accessibilityLabel={t(
          index >= 0 ? "workspace.sessionOrganization.unpin" : "workspace.sessionOrganization.pin",
          { name },
        )}
        disabled={repairRequired}
        onPress={togglePin}
      />
    </View>
  );
}

function SessionGroupEditor({
  controller,
  group,
  back,
  onSaved,
  lockedIds = [],
  initialMembers,
  minMembers = 2,
}: {
  controller: SessionOrganizationController;
  group?: SessionGroup;
  back: () => void;
  /** Runs after a successful save. Defaults to `back`. */
  onSaved?: () => void;
  /** Sessions that stay selected, such as the one that opened Join group. */
  lockedIds?: string[];
  initialMembers?: string[];
  /** New groups from Manage sessions need two members. Join group can start with one. */
  minMembers?: number;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(group?.name ?? "");
  const { agents, agentsById, pending, repairRequired, save } = controller;
  const hiddenMembers = (group?.members ?? []).filter((id) => !agentsById.has(id));
  const [members, setMembers] = useState(() => {
    const visible = (initialMembers ?? group?.members ?? []).filter((id) => agentsById.has(id));
    return [...new Set([...visible, ...lockedIds])];
  });
  const [query, setQuery] = useState("");
  const sessionIds = agents.map(({ id }) => id);
  const persist = useCallback(
    async (ids: string[], keepHidden: boolean) => {
      const nextMembers = keepHidden ? [...new Set([...ids, ...hiddenMembers])] : ids;
      if (
        await save((current) =>
          writeSessionGroup(current, {
            id: group?.id ?? `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: name.trim(),
            members: nextMembers,
          }),
        )
      )
        (onSaved ?? back)();
    },
    [back, group?.id, hiddenMembers, name, onSaved, save],
  );
  const dissolve = useCallback(() => void persist([], false), [persist]);
  const saveGroup = useCallback(
    () => void persist([...new Set([...lockedIds, ...members])], true),
    [lockedIds, members, persist],
  );
  const visibleSessionIds = useMemo(
    () =>
      sessionIds.filter((id) =>
        matchesSessionGroupQuery({
          id,
          title: agentsById.get(id)?.title ?? id.slice(0, 8),
          query,
        }),
      ),
    [agentsById, query, sessionIds],
  );
  const requiredMembers = group ? 1 : minMembers;
  return (
    <View style={styles.body}>
      <Text style={styles.sectionTitle}>
        {group
          ? t("workspace.sessionOrganization.editGroup")
          : t("workspace.sessionOrganization.newGroup")}
      </Text>
      <Text style={styles.hint}>{t("workspace.sessionOrganization.groupEditorDescription")}</Text>
      {repairRequired ? (
        <View style={styles.repairNotice} accessibilityRole="alert">
          <Text style={styles.repairTitle}>{t("workspace.sessionOrganization.repairTitle")}</Text>
          <Text style={styles.repairDescription}>
            {t("workspace.sessionOrganization.repairDescription")}
          </Text>
        </View>
      ) : null}
      <FormTextInput
        initialValue={name}
        onChangeText={setName}
        maxLength={60}
        placeholder={t("workspace.sessionOrganization.groupName")}
        accessibilityLabel={t("workspace.sessionOrganization.groupName")}
      />
      <FormTextInput
        initialValue={query}
        onChangeText={setQuery}
        placeholder={t("workspace.sessionOrganization.searchGroup")}
        accessibilityLabel={t("workspace.sessionOrganization.searchGroup")}
      />
      {visibleSessionIds.length === 0 ? (
        <Text
          style={styles.hint}
          accessibilityLiveRegion="polite"
          testID="session-group-editor-empty"
        >
          {sessionIds.length === 0
            ? t("workspace.sessionOrganization.noGroupSessions")
            : t("workspace.sessionOrganization.noGroupSearchResults")}
        </Text>
      ) : (
        visibleSessionIds.map((id) => (
          <SessionMemberRow
            key={id}
            id={id}
            title={agentsById.get(id)?.title ?? id.slice(0, 8)}
            index={members.indexOf(id)}
            count={members.length}
            locked={lockedIds.includes(id)}
            setMembers={setMembers}
          />
        ))
      )}
      <View style={styles.actions}>
        <Button size="sm" variant="ghost" onPress={back}>
          {t("workspace.sessionOrganization.back")}
        </Button>
        {group ? (
          <Button size="sm" variant="ghost" disabled={pending || repairRequired} onPress={dissolve}>
            {t("workspace.sessionOrganization.dissolve")}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={pending || repairRequired || !name.trim() || members.length < requiredMembers}
          onPress={saveGroup}
        >
          {t("workspace.sessionOrganization.save")}
        </Button>
      </View>
    </View>
  );
}

function SessionMemberRow({
  id,
  title,
  index,
  count,
  locked = false,
  setMembers,
}: {
  id: string;
  title: string;
  index: number;
  count: number;
  locked?: boolean;
  setMembers: Dispatch<SetStateAction<string[]>>;
}) {
  const { t } = useTranslation();
  const toggle = useCallback(() => {
    if (locked) return;
    setMembers((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }, [id, locked, setMembers]);
  const moveEarlier = useCallback(
    () => setMembers((current) => moveSessionItem(current, id, -1)),
    [id, setMembers],
  );
  const moveLater = useCallback(
    () => setMembers((current) => moveSessionItem(current, id, 1)),
    [id, setMembers],
  );
  return (
    <View style={styles.row}>
      <CheckboxRow
        checked={index >= 0}
        onToggle={toggle}
        disabled={locked}
        accessibilityLabel={t("workspace.sessionOrganization.memberCheckbox", {
          name: title,
          id: id.slice(0, 8),
        })}
        style={styles.memberRow}
        testID={`session-group-member-toggle-${id}`}
      >
        <View style={styles.memberText}>
          <Text style={styles.label} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.muted}>{id.slice(0, 8)}</Text>
        </View>
      </CheckboxRow>
      {index >= 0 ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ArrowUp}
            accessibilityLabel={t("workspace.sessionOrganization.moveEarlier", {
              name: title,
            })}
            disabled={index === 0}
            onPress={moveEarlier}
          />
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ArrowDown}
            accessibilityLabel={t("workspace.sessionOrganization.moveLater", {
              name: title,
            })}
            disabled={index === count - 1}
            onPress={moveLater}
          />
        </>
      ) : null}
    </View>
  );
}

function JoinGroupButton({
  groupId,
  name,
  agentId,
  addToGroup,
  onJoined,
}: {
  groupId: string;
  name: string;
  agentId: string | null;
  addToGroup: SessionOrganizationController["addToGroup"];
  onJoined: () => void;
}) {
  const join = useCallback(() => {
    if (!agentId) return;
    void addToGroup(groupId, agentId).then((saved) => {
      if (saved) onJoined();
      return undefined;
    });
  }, [addToGroup, agentId, groupId, onJoined]);
  return (
    <Button variant="ghost" size="sm" leftIcon={Layers} onPress={join}>
      {name}
    </Button>
  );
}

export function SessionJoinDialog({
  controller,
  agentId,
  onClose,
}: {
  controller: SessionOrganizationController;
  agentId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const groups = controller.state.groups;
  const showEditor = agentId !== null && (creating || groups.length === 0);
  const close = useCallback(() => {
    setCreating(false);
    onClose();
  }, [onClose]);
  const header = useMemo(() => ({ title: t("workspace.sessionOrganization.joinGroup") }), [t]);
  const stopCreating = useCallback(() => setCreating(false), []);
  const startCreating = useCallback(() => setCreating(true), []);
  const editorBack = groups.length > 0 ? stopCreating : close;
  return (
    <AdaptiveModalSheet
      visible={agentId !== null}
      onClose={close}
      header={header}
      testID="session-join-group"
    >
      {showEditor && agentId ? (
        <SessionGroupEditor
          key={agentId}
          controller={controller}
          back={editorBack}
          onSaved={close}
          lockedIds={[agentId]}
          initialMembers={[agentId]}
          minMembers={1}
        />
      ) : (
        <View style={styles.body}>
          {groups.map((group) => (
            <JoinGroupButton
              key={group.id}
              groupId={group.id}
              name={group.name}
              agentId={agentId}
              addToGroup={controller.addToGroup}
              onJoined={close}
            />
          ))}
          <Button variant="secondary" size="sm" leftIcon={Layers} onPress={startCreating}>
            {t("workspace.sessionOrganization.newGroup")}
          </Button>
        </View>
      )}
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  group: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    height: 30,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    position: "relative",
  },
  active: { backgroundColor: theme.colors.surfaceSelected },
  expandedGroup: { alignSelf: "stretch", minHeight: 44, height: undefined },
  groupResizable: { paddingRight: 8 },
  resizeGrip: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    width: 8,
    zIndex: 4,
    alignItems: "center",
    justifyContent: "center",
    ...(isWeb ? ({ cursor: "col-resize" } as object) : null),
  },
  resizeGripLine: {
    width: 1,
    height: 12,
    borderRadius: 1,
    backgroundColor: theme.colors.foregroundExtraMuted,
    opacity: 0.35,
  },
  resizeGripLineVisible: {
    backgroundColor: theme.colors.accent,
    opacity: 1,
  },
  closedSession: { paddingHorizontal: 7, gap: 6, minWidth: 88 },
  groupLabel: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 6,
  },
  arrow: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    borderLeftWidth: 1,
    borderColor: theme.colors.border,
  },
  label: { fontSize: 13, color: theme.colors.foreground, flexShrink: 1 },
  muted: { fontSize: 11, color: theme.colors.foregroundMuted },
  runningCount: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: GROUP_COUNT_GAP,
    flexShrink: 0,
    marginRight: 4,
  },
  runningNumber: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    color: theme.colors.statusDotRunning,
  },
  groupTotal: {
    minWidth: 12,
    textAlign: "center",
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    color: theme.colors.foregroundMuted,
  },
  memberStatus: { fontSize: 11, color: theme.colors.foregroundMuted, maxWidth: 88 },
  hint: {
    fontSize: 12,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
    paddingHorizontal: 8,
    paddingTop: 4,
  },
  repairNotice: {
    padding: 8,
    gap: 3,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  repairTitle: {
    fontSize: 12,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  repairDescription: {
    fontSize: 11,
    color: theme.colors.foregroundMuted,
  },
  widthPanel: {
    padding: 8,
    gap: 6,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  widthReadout: {
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
    paddingHorizontal: 8,
  },
  widthModeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    paddingHorizontal: 2,
  },
  widthStepRow: {
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 2,
  },
  body: { padding: 8, gap: 5 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 36, gap: 4 },
  rowName: { flex: 1, minWidth: 0, paddingVertical: 6, paddingHorizontal: 7 },
  memberRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 7,
  },
  memberText: { flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 6 },
}));
