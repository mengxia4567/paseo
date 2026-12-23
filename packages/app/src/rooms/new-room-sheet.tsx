import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import X from "lucide-react-native/icons/x";
import {
  AdaptiveModalSheet,
  SheetHeaderSubtitle,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import type { Theme } from "@/styles/theme";
import { RoomAvatar } from "./room-avatar";
import { groupDirectoryByProject, type RoomDirectoryAgent } from "./directory";
import { localizeRoomError } from "./errors";

const ThemedX = withUnistyles(X);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function NewRoomSheet({
  visible,
  hostLabel,
  directory,
  creating,
  offline,
  onClose,
  onCreate,
}: {
  visible: boolean;
  hostLabel: string;
  directory: RoomDirectoryAgent[];
  creating: boolean;
  offline?: boolean;
  onClose: () => void;
  onCreate: (input: { name: string; purpose: string; memberAgentIds: string[] }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const needle = query.trim().toLowerCase();
  const visibleAgents = useMemo(
    () =>
      directory.filter(
        (agent) =>
          !needle ||
          [agent.title, agent.handle, agent.workspace, agent.project, agent.provider].some(
            (value) => value.toLowerCase().includes(needle),
          ),
      ),
    [directory, needle],
  );
  const selectedAgents = useMemo(
    () =>
      selected
        .map((agentId) => directory.find((agent) => agent.agentId === agentId))
        .filter((agent): agent is RoomDirectoryAgent => Boolean(agent)),
    [directory, selected],
  );

  const reset = useCallback(() => {
    setName("");
    setPurpose("");
    setQuery("");
    setSelected([]);
    setNameError(null);
    setSubmitError(null);
    setSubmitting(false);
    setResetKey((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!visible) reset();
  }, [reset, visible]);

  const handleClose = useCallback(() => {
    reset();
    onClose();
  }, [onClose, reset]);

  const handleNameChange = useCallback((value: string) => {
    setName(value);
    setNameError(null);
  }, []);

  const toggleMember = useCallback((agentId: string) => {
    setSelected((current) =>
      current.includes(agentId) ? current.filter((id) => id !== agentId) : [...current, agentId],
    );
  }, []);

  const handleCreate = useCallback(async () => {
    if (offline || creating || submitting) return;
    if (!name.trim()) {
      setNameError(t("rooms.nameRequired"));
      return;
    }
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onCreate({
        name: name.trim(),
        purpose: purpose.trim(),
        memberAgentIds: selected,
      });
    } catch (error) {
      setSubmitError(localizeRoomError(error, t));
    } finally {
      setSubmitting(false);
    }
  }, [creating, name, offline, onCreate, purpose, selected, submitting, t]);
  const handleCreatePress = useCallback(() => {
    void handleCreate();
  }, [handleCreate]);
  const clearSubmitError = useCallback(() => setSubmitError(null), []);

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("rooms.newTitle"),
      subtitle: <SheetHeaderSubtitle text={t("rooms.newSubtitle")} />,
    }),
    [t],
  );

  const busy = creating || submitting;
  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Text style={styles.footerNote}>
          {selected.length > 0
            ? t("rooms.selectedCount", { count: selected.length })
            : t("rooms.addLater")}
        </Text>
        <Button variant="secondary" onPress={handleClose}>
          {t("rooms.cancel")}
        </Button>
        <Button
          variant="default"
          disabled={busy || offline}
          loading={busy}
          accessibilityHint={offline ? t("rooms.offlineBody") : undefined}
          testID="rooms-create-submit"
          onPress={handleCreatePress}
        >
          {busy ? t("rooms.creating") : t("rooms.create")}
        </Button>
      </View>
    ),
    [busy, handleClose, handleCreatePress, offline, selected.length, t],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={handleClose}
      header={header}
      footer={footer}
      testID="rooms-new-sheet"
    >
      {offline ? (
        <Alert
          variant="warning"
          size="sm"
          title={t("rooms.offlineTitle")}
          description={t("rooms.offlineNewRoomBody")}
          testID="rooms-new-offline"
        />
      ) : null}
      {submitError ? (
        <Alert variant="error" size="sm" description={submitError} testID="rooms-new-error">
          <Button variant="ghost" size="sm" onPress={clearSubmitError}>
            {t("rooms.dismiss")}
          </Button>
        </Alert>
      ) : null}
      <Field label={t("rooms.nameLabel")} error={nameError}>
        <FormTextInput
          initialValue={name}
          resetKey={resetKey}
          onChangeText={handleNameChange}
          placeholder={t("rooms.namePlaceholder")}
          testID="rooms-new-name"
        />
      </Field>
      <Field label={t("rooms.purposeLabel")}>
        <FormTextInput
          initialValue={purpose}
          resetKey={resetKey}
          onChangeText={setPurpose}
          placeholder={t("rooms.purposePlaceholder")}
          testID="rooms-new-purpose"
        />
      </Field>
      <Text style={styles.section}>{t("rooms.initialMembers")}</Text>
      {selectedAgents.length > 0 ? (
        <View style={styles.selectedChips}>
          {selectedAgents.map((agent) => (
            <SelectedAgentChip key={agent.agentId} agent={agent} onToggle={toggleMember} />
          ))}
        </View>
      ) : null}
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t("rooms.sessionSearch", { host: hostLabel })}
        clearAccessibilityLabel={t("rooms.close")}
        fullWidth
        testID="rooms-new-search"
      />
      <NewRoomMemberList
        directory={directory}
        visibleAgents={visibleAgents}
        selected={selected}
        onToggle={toggleMember}
      />
    </AdaptiveModalSheet>
  );
}

function SelectedAgentChip({
  agent,
  onToggle,
}: {
  agent: RoomDirectoryAgent;
  onToggle: (agentId: string) => void;
}) {
  const { t } = useTranslation();
  const remove = useCallback(() => onToggle(agent.agentId), [agent.agentId, onToggle]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={t("rooms.removeSelectedMember", { handle: agent.handle })}
      onPress={remove}
      highlightStyle={styles.chipHighlight}
      style={styles.selectedChip}
      testID={`rooms-new-selected-${agent.agentId}`}
    >
      <RoomAvatar label={agent.title} seed={agent.agentId} size={18} />
      <Text style={styles.chipText}>@{agent.handle}</Text>
      <ThemedX size={14} uniProps={mutedIcon} />
    </PressHighlight>
  );
}

function NewRoomMemberList({
  directory,
  visibleAgents,
  selected,
  onToggle,
}: {
  directory: RoomDirectoryAgent[];
  visibleAgents: RoomDirectoryAgent[];
  selected: string[];
  onToggle: (agentId: string) => void;
}) {
  const { t } = useTranslation();
  if (directory.length === 0) {
    return (
      <View style={styles.empty} testID="rooms-new-no-sessions">
        <Text style={styles.emptyTitle}>{t("rooms.noSessionsTitle")}</Text>
        <Text style={styles.emptyBody}>{t("rooms.noSessionsBody")}</Text>
      </View>
    );
  }
  if (visibleAgents.length === 0) {
    return (
      <View style={styles.empty} testID="rooms-new-search-empty">
        <Text style={styles.emptyTitle}>{t("rooms.noSessionSearchTitle")}</Text>
        <Text style={styles.emptyBody}>{t("rooms.noSessionSearchBody")}</Text>
      </View>
    );
  }
  const groups = groupDirectoryByProject(visibleAgents);
  return (
    <>
      {groups.map((group) => (
        <View key={`${group.project}/${group.workspace}`}>
          <Text style={styles.group}>
            {group.project} / {group.workspace}
          </Text>
          {group.agents.map((agent) => (
            <NewRoomMemberRow
              key={agent.agentId}
              agent={agent}
              picked={selected.includes(agent.agentId)}
              addLabel={t("rooms.add")}
              selectedLabel={t("rooms.selected")}
              onToggle={onToggle}
            />
          ))}
        </View>
      ))}
    </>
  );
}

function NewRoomMemberRow({
  agent,
  picked,
  addLabel,
  selectedLabel,
  onToggle,
}: {
  agent: RoomDirectoryAgent;
  picked: boolean;
  addLabel: string;
  selectedLabel: string;
  onToggle: (agentId: string) => void;
}) {
  const handlePress = useCallback(() => onToggle(agent.agentId), [agent.agentId, onToggle]);
  const accessibilityState = useMemo(() => ({ checked: picked }), [picked]);
  return (
    <PressHighlight
      accessibilityRole="checkbox"
      accessibilityState={accessibilityState}
      accessibilityLabel={`${agent.title} @${agent.handle}`}
      onPress={handlePress}
      highlightStyle={styles.rowHighlight}
      style={styles.row}
      testID={`rooms-new-member-${agent.agentId}`}
    >
      <RoomAvatar label={agent.title} seed={agent.agentId} />
      <View style={styles.rowText}>
        <Text style={styles.title}>{agent.title}</Text>
        <Text style={styles.meta}>
          @{agent.handle} · {agent.provider}
        </Text>
      </View>
      <Text style={styles.action}>{picked ? selectedLabel : addLabel}</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  footerNote: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  section: {
    marginTop: theme.spacing[3],
    marginBottom: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  selectedChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  selectedChip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
  },
  chipHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  chipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  group: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
    marginBottom: theme.spacing[1],
  },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  rowHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  action: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  empty: {
    paddingVertical: theme.spacing[4],
    gap: theme.spacing[1],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  emptyBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
