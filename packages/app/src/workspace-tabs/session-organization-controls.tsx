import { useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { View } from "react-native";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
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
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { FormTextInput } from "@/components/ui/form-field";
import {
  groupKey,
  moveSessionItem,
  sessionKey,
  toggleSessionPin,
  writeSessionGroup,
  type SessionGroup,
} from "./session-organization";
import type { SessionOrganizationController } from "./use-session-organization";

const GroupIcon = withUnistyles(Layers, (theme) => ({ color: theme.colors.foregroundMuted }));
const Chevron = withUnistyles(ChevronDown, (theme) => ({ color: theme.colors.foregroundMuted }));
const MenuPencil = withUnistyles(Pencil, (theme) => ({ color: theme.colors.foregroundMuted }));
const MenuUngroup = withUnistyles(Ungroup, (theme) => ({ color: theme.colors.foregroundMuted }));
const MENU_PENCIL_ICON = <MenuPencil size={16} />;
const MENU_UNGROUP_ICON = <MenuUngroup size={16} />;
const noSelect = () => {};
const noOptions: [] = [];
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
}: {
  option: { id: string; label: string; description?: string };
  selected: boolean;
  active: boolean;
  onPress: () => void;
  onRename: (id: string, title: string) => void;
}) {
  const { t } = useTranslation();
  const rename = useCallback(
    () => onRename(option.id, option.label),
    [onRename, option.id, option.label],
  );
  return (
    <ContextMenu>
      <ComboboxItem
        label={option.label}
        description={option.description}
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

export function SessionGroupChip({
  group,
  controller,
  paneId,
  activeAgentId,
  fixed,
  width,
  expandedWidth,
}: {
  group: SessionGroup;
  controller: SessionOrganizationController;
  paneId?: string;
  activeAgentId?: string;
  fixed: boolean;
  width?: number;
  expandedWidth?: boolean;
}) {
  const { t } = useTranslation();
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [lastAgentId, setLastAgentId] = useState<string>();
  const options = group.members.flatMap((id) => {
    const agent = controller.agentsById.get(id);
    return agent ? [{ id, label: agent.title, description: id.slice(0, 8) }] : [];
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
      option: { id: string; label: string; description?: string };
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => <GroupMemberOption {...props} onRename={renameMember} />,
    [renameMember],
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
  return (
    <View
      ref={anchor}
      style={[
        styles.group,
        activeAgentId && styles.active,
        expandedWidth && styles.expandedGroup,
        width ? { width } : null,
      ]}
    >
      <ContextMenu>
        <ContextMenuTrigger
          accessibilityRole="button"
          accessibilityLabel={group.name}
          onPress={activateGroup}
          style={styles.groupLabel}
        >
          {fixed ? <SessionPinIcon size={14} /> : <GroupIcon size={14} />}
          <Text style={styles.label} numberOfLines={1}>
            {group.name}
          </Text>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem leading={MENU_PENCIL_ICON} onSelect={renameGroup}>
            {t("workspace.sessionOrganization.renameGroup")}
          </ContextMenuItem>
          <ContextMenuItem leading={MENU_UNGROUP_ICON} onSelect={dissolveGroup}>
            {t("workspace.sessionOrganization.dissolve")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("workspace.sessionOrganization.openGroup", { name: group.name })}
        accessibilityState={expanded}
        onPress={openGroup}
        onPressIn={stopArrowPress}
        style={styles.arrow}
      >
        <Text style={styles.muted}>{options.length}</Text>
        <Chevron size={14} />
      </Pressable>
      <Combobox
        anchorRef={anchor}
        open={open}
        onOpenChange={setOpen}
        options={options}
        value={selected ?? ""}
        onSelect={select}
        renderOption={renderOption}
        searchable
        desktopMinWidth={250}
        title={group.name}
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
        initialValue={renamingGroup ? group.name : (renameTarget?.title ?? "")}
        onClose={closeRename}
        onSubmit={submitRename}
      />
    </View>
  );
}

type ManagePage = { kind: "overview" } | { kind: "group"; id?: string };

export function SessionOrganizationButton({
  controller,
}: {
  controller: SessionOrganizationController;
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
          <SessionOrganizationOverview controller={controller} edit={editGroup} />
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
}: {
  controller: SessionOrganizationController;
  edit: (id?: string) => void;
}) {
  const { t } = useTranslation();
  const { state, agents } = controller;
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
      <Button variant="secondary" size="sm" leftIcon={Layers} onPress={createGroup}>
        {t("workspace.sessionOrganization.newGroup")}
      </Button>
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
  const { state, pending, save } = controller;
  const index = state.pinned.indexOf(itemKey);
  const editSelected = useCallback(() => edit(groupId), [edit, groupId]);
  const moveEarlier = useCallback(
    () => void save({ ...state, pinned: moveSessionItem(state.pinned, itemKey, -1) }),
    [itemKey, save, state],
  );
  const moveLater = useCallback(
    () => void save({ ...state, pinned: moveSessionItem(state.pinned, itemKey, 1) }),
    [itemKey, save, state],
  );
  const togglePin = useCallback(
    () => void save(toggleSessionPin(state, itemKey)),
    [itemKey, state, save],
  );
  return (
    <View style={styles.row}>
      <Pressable disabled={!groupId || pending} onPress={editSelected} style={styles.rowName}>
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
            disabled={pending || index === 0}
            onPress={moveEarlier}
          />
          <Button
            size="sm"
            variant="ghost"
            leftIcon={ArrowDown}
            accessibilityLabel={t("workspace.sessionOrganization.moveLater", { name })}
            disabled={pending || index === state.pinned.length - 1}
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
        disabled={pending}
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
  const { agents, agentsById, pending, state, save } = controller;
  const hiddenMembers = (group?.members ?? []).filter((id) => !agentsById.has(id));
  const [members, setMembers] = useState(() => {
    const visible = (initialMembers ?? group?.members ?? []).filter((id) => agentsById.has(id));
    return [...new Set([...visible, ...lockedIds])];
  });
  const [query, setQuery] = useState("");
  const [base] = useState(() => ({ raw: controller.raw, state }));
  const sessionIds = agents.map(({ id }) => id);
  const persist = useCallback(
    async (ids: string[], keepHidden: boolean) => {
      const nextMembers = keepHidden ? [...new Set([...ids, ...hiddenMembers])] : ids;
      if (
        await save(
          writeSessionGroup(base.state, {
            id: group?.id ?? `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: name.trim(),
            members: nextMembers,
          }),
          base.raw,
        )
      )
        (onSaved ?? back)();
    },
    [back, base, group?.id, hiddenMembers, name, onSaved, save],
  );
  const dissolve = useCallback(() => void persist([], false), [persist]);
  const saveGroup = useCallback(
    () => void persist([...new Set([...lockedIds, ...members])], true),
    [lockedIds, members, persist],
  );
  const requiredMembers = group ? 1 : minMembers;
  return (
    <View style={styles.body}>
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
      {sessionIds
        .filter((id) =>
          `${agentsById.get(id)?.title ?? ""} ${id}`
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
        )
        .map((id) => (
          <SessionMemberRow
            key={id}
            id={id}
            title={agentsById.get(id)?.title ?? id.slice(0, 8)}
            index={members.indexOf(id)}
            count={members.length}
            locked={lockedIds.includes(id)}
            setMembers={setMembers}
          />
        ))}
      <View style={styles.actions}>
        <Button size="sm" variant="ghost" onPress={back}>
          {t("workspace.sessionOrganization.back")}
        </Button>
        {group ? (
          <Button size="sm" variant="ghost" disabled={pending} onPress={dissolve}>
            {t("workspace.sessionOrganization.dissolve")}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={pending || !name.trim() || members.length < requiredMembers}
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
  const checked = useMemo(() => ({ checked: index >= 0 }), [index]);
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
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={checked}
        style={styles.rowName}
        onPress={toggle}
      >
        <Text style={styles.label} numberOfLines={1}>
          {index >= 0 ? "\u2611 " : "\u2610 "}
          {title}
        </Text>
        <Text style={styles.muted}>{id.slice(0, 8)}</Text>
      </Pressable>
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
    minWidth: 88,
    maxWidth: 184,
    height: 30,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  active: { backgroundColor: theme.colors.surfaceSelected },
  expandedGroup: { alignSelf: "stretch", maxWidth: undefined, height: 42 },
  closedSession: { paddingHorizontal: 7, gap: 6 },
  groupLabel: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 6,
    height: "100%",
  },
  arrow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    height: "100%",
    borderLeftWidth: 1,
    borderColor: theme.colors.border,
  },
  label: { fontSize: 13, color: theme.colors.foreground, flexShrink: 1 },
  muted: { fontSize: 11, color: theme.colors.foregroundMuted },
  hint: {
    fontSize: 12,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  body: { padding: 8, gap: 5 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 36, gap: 4 },
  rowName: { flex: 1, minWidth: 0, paddingVertical: 6, paddingHorizontal: 7 },
  actions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 6 },
}));
