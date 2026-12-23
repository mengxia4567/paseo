import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomMember } from "@getpaseo/protocol/rooms/types";
import {
  AdaptiveModalSheet,
  SheetHeaderSubtitle,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { StatusBadge } from "@/components/ui/status-badge";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { confirmDialog } from "@/utils/confirm-dialog";
import { RoomAvatar } from "./room-avatar";
import { groupDirectoryByProject, type RoomDirectoryAgent } from "./directory";
import { localizeRoomError } from "./errors";

type MemberAction = "add" | "remove";

interface MemberOperation {
  status: "pending" | "success" | "error";
  action: MemberAction;
  message?: string;
}

export function MembersSheet({
  visible,
  serverId,
  hostLabel,
  roomName,
  focusAgentId,
  members,
  directory,
  mutationsDisabled,
  onClose,
  onAdd,
  onRemove,
}: {
  visible: boolean;
  serverId: string;
  hostLabel: string;
  roomName: string;
  focusAgentId?: string | null;
  members: RoomMember[];
  directory: RoomDirectoryAgent[];
  mutationsDisabled?: boolean;
  onClose: () => void;
  onAdd: (agentId: string) => Promise<void>;
  onRemove: (agentId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [operations, setOperations] = useState<Record<string, MemberOperation>>({});
  const [sheetError, setSheetError] = useState<string | null>(null);
  const clearSheetError = useCallback(() => setSheetError(null), []);
  useEffect(() => {
    if (visible) return;
    setQuery("");
    setOperations({});
    setSheetError(null);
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
  const orderedCurrent = focusAgentId
    ? [...current].sort(
        (left, right) =>
          Number(right.agentId === focusAgentId) - Number(left.agentId === focusAgentId),
      )
    : current;
  const available = directory.filter((agent) => !memberIds.has(agent.agentId) && matches(agent));
  const groups = groupDirectoryByProject(available);

  const runAction = useCallback(
    async (agent: RoomDirectoryAgent, action: MemberAction) => {
      if (mutationsDisabled) return;
      if (action === "remove" && !agent.available) {
        const confirmed = await confirmDialog({
          title: t("rooms.removeUnavailableTitle"),
          message: t("rooms.removeUnavailableBody", {
            name: agent.title || agent.handle,
          }),
          confirmLabel: t("rooms.removeUnavailableConfirm"),
          cancelLabel: t("rooms.cancel"),
          destructive: true,
        });
        if (!confirmed) return;
      }
      setSheetError(null);
      setOperations((currentOperations) => ({
        ...currentOperations,
        [agent.agentId]: { status: "pending", action },
      }));
      try {
        if (action === "add") {
          await onAdd(agent.agentId);
        } else {
          await onRemove(agent.agentId);
        }
        setOperations((currentOperations) => ({
          ...currentOperations,
          [agent.agentId]: { status: "success", action },
        }));
      } catch (error) {
        const message = localizeRoomError(error, t);
        setSheetError(message);
        setOperations((currentOperations) => ({
          ...currentOperations,
          [agent.agentId]: { status: "error", action, message },
        }));
      }
    },
    [mutationsDisabled, onAdd, onRemove, t],
  );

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
      {sheetError ? (
        <Alert variant="error" size="sm" description={sheetError} testID="rooms-members-error">
          <Button variant="ghost" size="sm" onPress={clearSheetError}>
            {t("rooms.dismiss")}
          </Button>
        </Alert>
      ) : null}
      <Text style={styles.section}>{t("rooms.currentMembers", { count: members.length })}</Text>
      {orderedCurrent.length === 0 ? (
        <Text style={styles.empty}>{t("rooms.noMemberMatch")}</Text>
      ) : (
        orderedCurrent.map((agent) => (
          <MemberRow
            key={agent.agentId}
            agent={agent}
            serverId={serverId}
            focused={focusAgentId === agent.agentId}
            actionLabel={t("rooms.remove")}
            actionPendingLabel={t("rooms.removing")}
            statusLabel={memberStatusLabel(agent, t)}
            notDeliverableLabel={agent.available ? null : t("rooms.notDeliverable")}
            operation={operations[agent.agentId]}
            disabled={mutationsDisabled}
            action="remove"
            onAction={runAction}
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
                focused={focusAgentId === agent.agentId}
                actionLabel={t("rooms.add")}
                actionPendingLabel={t("rooms.adding")}
                statusLabel={memberStatusLabel(agent, t)}
                notDeliverableLabel={null}
                operation={operations[agent.agentId]}
                disabled={mutationsDisabled}
                action="add"
                onAction={runAction}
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

function memberStatusLabel(agent: RoomDirectoryAgent, t: TFunction): string {
  if (!agent.available) return t("rooms.statusUnknown");
  return agent.running ? t("rooms.running") : t("rooms.idle");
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
    available: false,
  };
}

function MemberRow({
  agent,
  serverId,
  focused,
  actionLabel,
  actionPendingLabel,
  statusLabel,
  notDeliverableLabel,
  operation,
  disabled,
  action,
  onAction,
  actionTestID,
  testID,
}: {
  agent: RoomDirectoryAgent;
  serverId: string;
  focused: boolean;
  actionLabel: string;
  actionPendingLabel: string;
  statusLabel: string;
  notDeliverableLabel: string | null;
  operation?: MemberOperation;
  disabled?: boolean;
  action: MemberAction;
  onAction: (agent: RoomDirectoryAgent, action: MemberAction) => void | Promise<void>;
  actionTestID: string;
  testID: string;
}) {
  const { t } = useTranslation();
  const openAgent = useCallback(() => {
    if (!agent.available) return;
    navigateToAgent({ serverId, agentId: agent.agentId });
  }, [agent.agentId, agent.available, serverId]);
  const handleAction = useCallback(() => {
    void onAction(agent, action);
  }, [action, agent, onAction]);
  const accessibilityState = useMemo(() => ({ selected: focused }), [focused]);
  const pending = operation?.status === "pending";
  const operationLabel = memberOperationLabel(operation, t);
  const statusDotStyle = memberStatusDotStyle(agent);
  return (
    <View
      style={[styles.row, focused ? styles.rowFocused : null]}
      accessibilityState={accessibilityState}
      testID={testID}
    >
      <PressHighlight
        accessibilityRole={agent.available ? "button" : undefined}
        accessibilityLabel={t("rooms.memberRowLabel", {
          name: agent.title,
          handle: agent.handle,
          status: statusLabel,
        })}
        onPress={agent.available ? openAgent : undefined}
        disabled={!agent.available}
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
          {notDeliverableLabel ? (
            <StatusBadge label={notDeliverableLabel} variant="warning" size="xs" />
          ) : null}
        </View>
      </PressHighlight>
      <View style={styles.statusColumn}>
        <View style={styles.statusLine}>
          <View style={[styles.statusDot, statusDotStyle]} />
          <Text style={styles.status}>{statusLabel}</Text>
        </View>
        {operationLabel ? (
          <Text
            style={operation?.status === "error" ? styles.operationError : styles.operationSuccess}
            accessibilityRole={operation?.status === "error" ? "alert" : undefined}
            accessibilityLiveRegion={operation?.status === "error" ? "assertive" : "polite"}
          >
            {operationLabel}
          </Text>
        ) : null}
      </View>
      <Button
        variant="outline"
        onPress={handleAction}
        disabled={disabled || pending}
        loading={pending}
        hitSlop={8}
        accessibilityLabel={`${pending ? actionPendingLabel : actionLabel} ${agent.title}`}
        testID={actionTestID}
        style={styles.actionButton}
      >
        {pending ? actionPendingLabel : actionLabel}
      </Button>
    </View>
  );
}

function memberOperationLabel(operation: MemberOperation | undefined, t: TFunction): string | null {
  if (!operation || operation.status === "pending") return null;
  if (operation.status === "error") return t("rooms.operationFailed");
  return operation.action === "add" ? t("rooms.memberAdded") : t("rooms.memberRemoved");
}

function memberStatusDotStyle(agent: RoomDirectoryAgent) {
  if (!agent.available) return styles.statusDotUnknown;
  if (agent.running) return styles.statusDotRunning;
  return styles.statusDotIdle;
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
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.base,
  },
  rowFocused: {
    backgroundColor: theme.colors.surface1,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.base,
  },
  rowHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  statusColumn: {
    alignItems: "flex-end",
    gap: 2,
    minWidth: 72,
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusDotRunning: {
    backgroundColor: theme.colors.statusSuccess,
  },
  statusDotIdle: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  statusDotUnknown: {
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
    backgroundColor: "transparent",
  },
  status: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  operationSuccess: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.sm,
  },
  operationError: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  actionButton: {
    minWidth: 64,
  },
}));
