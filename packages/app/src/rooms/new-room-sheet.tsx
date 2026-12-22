import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  AdaptiveModalSheet,
  SheetHeaderSubtitle,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { RoomAvatar } from "./room-avatar";
import { groupDirectoryByProject, type RoomDirectoryAgent } from "./directory";

export function NewRoomSheet({
  visible,
  hostLabel,
  directory,
  creating,
  onClose,
  onCreate,
}: {
  visible: boolean;
  hostLabel: string;
  directory: RoomDirectoryAgent[];
  creating: boolean;
  onClose: () => void;
  onCreate: (input: { name: string; purpose: string; memberAgentIds: string[] }) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [nameError, setNameError] = useState<string | null>(null);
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
  const groups = groupDirectoryByProject(visibleAgents);

  const reset = useCallback(() => {
    setName("");
    setPurpose("");
    setQuery("");
    setSelected([]);
    setNameError(null);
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

  const handleCreate = useCallback(() => {
    if (!name.trim()) {
      setNameError(t("rooms.nameRequired"));
      return;
    }
    onCreate({ name: name.trim(), purpose: purpose.trim(), memberAgentIds: selected });
  }, [name, onCreate, purpose, selected, t]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("rooms.newTitle"),
      subtitle: <SheetHeaderSubtitle text={t("rooms.newSubtitle")} />,
    }),
    [t],
  );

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
          disabled={creating}
          testID="rooms-create-submit"
          onPress={handleCreate}
        >
          {t("rooms.create")}
        </Button>
      </View>
    ),
    [creating, handleClose, handleCreate, selected.length, t],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={handleClose}
      header={header}
      footer={footer}
      testID="rooms-new-sheet"
    >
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
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t("rooms.sessionSearch", { host: hostLabel })}
        clearAccessibilityLabel={t("rooms.close")}
        fullWidth
        testID="rooms-new-search"
      />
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
              onToggle={toggleMember}
            />
          ))}
        </View>
      ))}
    </AdaptiveModalSheet>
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
  return (
    <PressHighlight
      accessibilityRole="button"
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
}));
