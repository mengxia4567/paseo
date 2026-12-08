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
import Pin from "lucide-react-native/icons/pin";
import PinOff from "lucide-react-native/icons/pin-off";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={group.name}
        onPress={activateGroup}
        style={styles.groupLabel}
      >
        {fixed ? <SessionPinIcon size={14} /> : <GroupIcon size={14} />}
        <Text style={styles.label} numberOfLines={1}>
          {group.name}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("workspace.sessionOrganization.openGroup", { name: group.name })}
        accessibilityState={expanded}
        onPress={openGroup}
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
        searchable
        desktopMinWidth={250}
        title={group.name}
        searchPlaceholder={t("workspace.sessionOrganization.searchGroup")}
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
}: {
  controller: SessionOrganizationController;
  group?: SessionGroup;
  back: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(group?.name ?? "");
  const [members, setMembers] = useState(group?.members ?? []);
  const [query, setQuery] = useState("");
  const { agents, agentsById, pending, state, save } = controller;
  const [base] = useState(() => ({ raw: controller.raw, state }));
  const sessionIds = [...new Set([...members, ...agents.map(({ id }) => id)])];
  const persist = useCallback(
    async (ids: string[]) => {
      if (
        await save(
          writeSessionGroup(base.state, {
            id: group?.id ?? `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: name.trim(),
            members: ids,
          }),
          base.raw,
        )
      )
        back();
    },
    [back, base, group?.id, name, save],
  );
  const dissolve = useCallback(() => void persist([]), [persist]);
  const saveGroup = useCallback(() => void persist(members), [members, persist]);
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
  setMembers,
}: {
  id: string;
  title: string;
  index: number;
  count: number;
  setMembers: Dispatch<SetStateAction<string[]>>;
}) {
  const { t } = useTranslation();
  const checked = useMemo(() => ({ checked: index >= 0 }), [index]);
  const toggle = useCallback(
    () =>
      setMembers((current) =>
        current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
      ),
    [id, setMembers],
  );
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
  body: { padding: 8, gap: 5 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 36, gap: 4 },
  rowName: { flex: 1, minWidth: 0, paddingVertical: 6, paddingHorizontal: 7 },
  actions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 6 },
}));
