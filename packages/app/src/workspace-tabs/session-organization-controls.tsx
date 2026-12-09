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
    ({
      option,
      selected: isSelected,
      active,
      onPress,
    }: {
      option: { id: string; label: string; description?: string };
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => (
      <ContextMenu>
        <ContextMenuTrigger onPress={onPress} accessibilityRole="button" accessibilityLabel={option.label}>
          <ComboboxItem
            label={option.label}
            description={option.description}
            selected={isSelected}
            active={active}
            onPress={onPress}
          />
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            leading={<MenuPencil size={16} />}
            onSelect={() => renameMember(option.id, option.label)}
          >
            {t("workspace.tabs.menu.rename")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    ),
    [renameMember, t],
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
          <ContextMenuItem
            leading={<MenuPencil size={16} />}
            onSelect={() => setRenamingGroup(true)}
          >
            {t("workspace.sessionOrganization.renameGroup")}
          </ContextMenuItem>
          <ContextMenuItem
            leading={<MenuUngroup size={16} />}
            onSelect={() => void controller.dissolveGroup(group.id)}
          >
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
      >
        {hiddenArchived > 0 ? (
          <Text style={styles.hint}>
            {t("workspace.sessionOrganization.hiddenArchived", { count: hiddenArchived })}
          </Text>
        ) : null}
      </Combobox>
      <AdaptiveRenameModal
        visible={renamingGroup || renameTarget !== null}
        title={
          renamingGroup
            ? t("workspace.sessionOrganization.renameGroup")
            : t("workspace.tabs.menu.renameAgent")
        }
        initialValue={renamingGroup ? group.name : (renameTarget?.title ?? "")}
        onClose={() => {
          setRenamingGroup(false);
          setRenameTarget(null);
        }}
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
}: {
  controller: SessionOrganizationController;
  group?: SessionGroup;
  back: () => void;
  /** Runs after a successful save. Defaults to `back`. */
  onSaved?: () => void;
  /** Sessions that stay selected, such as the one that opened Join group. */
  lockedIds?: string[];
  initialMembers?: string[];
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
          disabled={pending || !name.trim() || members.length < (group ? 1 : 2)}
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
  return (
    <AdaptiveModalSheet
      visible={agentId !== null}
      onClose={close}
      header={{ title: t("workspace.sessionOrganization.joinGroup") }}
      testID="session-join-group"
    >
      {showEditor && agentId ? (
        <SessionGroupEditor
          key={agentId}
          controller={controller}
          back={groups.length > 0 ? () => setCreating(false) : close}
          onSaved={close}
          lockedIds={[agentId]}
          initialMembers={[agentId]}
        />
      ) : (
        <View style={styles.body}>
          {groups.map((group) => (
            <Button
              key={group.id}
              variant="ghost"
              size="sm"
              leftIcon={Layers}
              onPress={() => {
                if (!agentId) return;
                void controller.addToGroup(group.id, agentId).then((saved) => {
                  if (saved) close();
                });
              }}
            >
              {group.name}
            </Button>
          ))}
          <Button variant="secondary" size="sm" leftIcon={Layers} onPress={() => setCreating(true)}>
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
  hint: { fontSize: 12, color: theme.colors.foregroundMuted, paddingHorizontal: 8, paddingBottom: 6 },
  body: { padding: 8, gap: 5 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 36, gap: 4 },
  rowName: { flex: 1, minWidth: 0, paddingVertical: 6, paddingHorizontal: 7 },
  actions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 6 },
}));
