import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomMember } from "@getpaseo/protocol/rooms/types";
import {
  AdaptiveModalSheet,
  SheetHeaderSubtitle,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { RoomAvatar } from "./room-avatar";
import { groupDirectoryByProject, type RoomDirectoryAgent } from "./directory";

export function MembersSheet({
  visible,
  serverId,
  hostLabel,
  roomName,
  members,
  directory,
  onClose,
  onAdd,
  onRemove,
}: {
  visible: boolean;
  serverId: string;
  hostLabel: string;
  roomName: string;
  members: RoomMember[];
  directory: RoomDirectoryAgent[];
  onClose: () => void;
  onAdd: (agentId: string) => void;
  onRemove: (agentId: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!visible) setQuery("");
  }, [visible]);

  const memberIds = useMemo(() => new Set(members.map((member) => member.agentId)), [members]);
  const needle = query.trim().toLowerCase();
  const matches = (agent: RoomDirectoryAgent) =>
    !needle ||
    [agent.title, agent.handle, agent.workspace, agent.project, agent.provider].some((value) =>
      value.toLowerCase().includes(needle),
    );
  const current = members
    .map(
      (member) =>
        directory.find((agent) => agent.agentId === member.agentId) ?? fallbackMember(member),
    )
    .filter(matches);
  const available = directory.filter((agent) => !memberIds.has(agent.agentId) && matches(agent));
  const groups = groupDirectoryByProject(available);
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("rooms.membersTitle"),
      subtitle: (
        <SheetHeaderSubtitle
          text={t("rooms.membersSubtitle", { name: roomName, host: hostLabel })}
        />
      ),
    }),
    [hostLabel, roomName, t],
  );
  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Text style={styles.footerNote}>{t("rooms.memberCount", { count: members.length })}</Text>
        <Button variant="default" onPress={onClose} testID="rooms-members-done">
          {t("rooms.done")}
        </Button>
      </View>
    ),
    [members.length, onClose, t],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onClose}
      header={header}
      footer={footer}
      testID="rooms-members-sheet"
    >
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t("rooms.memberSearch")}
        clearAccessibilityLabel={t("rooms.close")}
        fullWidth
        testID="rooms-members-search"
      />
      <Text style={styles.section}>{t("rooms.currentMembers", { count: members.length })}</Text>
      {current.length === 0 ? (
        <Text style={styles.empty}>{t("rooms.noMemberMatch")}</Text>
      ) : (
        current.map((agent) => (
          <MemberRow
            key={agent.agentId}
            agent={agent}
            serverId={serverId}
            actionLabel={t("rooms.remove")}
            statusLabel={agent.running ? t("rooms.running") : t("rooms.idle")}
            onAction={onRemove}
            actionTestID={`rooms-remove-${agent.agentId}`}
            testID={`rooms-member-${agent.agentId}`}
          />
        ))
      )}
      <Text style={styles.section}>{t("rooms.addSessions", { host: hostLabel })}</Text>
      {available.length === 0 ? (
        <Text style={styles.empty}>
          {needle ? t("rooms.noSessionMatch") : t("rooms.allJoined", { host: hostLabel })}
        </Text>
      ) : (
        groups.map((group) => (
          <View key={`${group.project}/${group.workspace}`}>
            <Text style={styles.group}>
              {group.project} / {group.workspace}
            </Text>
            {group.agents.map((agent) => (
              <MemberRow
                key={agent.agentId}
                agent={agent}
                serverId={serverId}
                actionLabel={t("rooms.add")}
                statusLabel={agent.running ? t("rooms.running") : t("rooms.idle")}
                onAction={onAdd}
                actionTestID={`rooms-add-${agent.agentId}`}
                testID={`rooms-available-${agent.agentId}`}
              />
            ))}
          </View>
        ))
      )}
    </AdaptiveModalSheet>
  );
}

function fallbackMember(member: RoomMember): RoomDirectoryAgent {
  return {
    agentId: member.agentId,
    handle: member.handle,
    title: member.title || member.handle,
    provider: "",
    project: "",
    workspace: "",
    running: false,
  };
}

function MemberRow({
  agent,
  serverId,
  actionLabel,
  statusLabel,
  onAction,
  actionTestID,
  testID,
}: {
  agent: RoomDirectoryAgent;
  serverId: string;
  actionLabel: string;
  statusLabel: string;
  onAction: (agentId: string) => void;
  actionTestID: string;
  testID: string;
}) {
  const openAgent = useCallback(() => {
    navigateToAgent({ serverId, agentId: agent.agentId });
  }, [agent.agentId, serverId]);
  const handleAction = useCallback(() => onAction(agent.agentId), [agent.agentId, onAction]);
  return (
    <View style={styles.row} testID={testID}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={agent.title}
        onPress={openAgent}
        highlightStyle={styles.rowHighlight}
        style={styles.rowMain}
      >
        <RoomAvatar label={agent.title} seed={agent.agentId} />
        <View style={styles.rowText}>
          <Text style={styles.title}>{agent.title}</Text>
          <Text style={styles.meta}>
            @{agent.handle}
            {agent.provider ? ` · ${agent.provider}` : ""}
          </Text>
        </View>
      </PressHighlight>
      <Text style={styles.status}>{statusLabel}</Text>
      <Button variant="outline" onPress={handleAction} testID={actionTestID}>
        {actionLabel}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  footerNote: {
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
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingVertical: theme.spacing[2],
  },
  group: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginBottom: theme.spacing[1],
  },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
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
  status: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
