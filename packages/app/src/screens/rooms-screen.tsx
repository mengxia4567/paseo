import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useLocalSearchParams } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import Pause from "lucide-react-native/icons/pause";
import Pencil from "lucide-react-native/icons/pencil";
import Play from "lucide-react-native/icons/play";
import Trash2 from "lucide-react-native/icons/trash";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RoomActivity, RoomDetail, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { CompactHeader } from "@/components/headers/compact-header";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { MenuHeader } from "@/components/headers/menu-header";
import { HostFilter } from "@/components/hosts/host-filter";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { StatusBadge } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { ShortcutKey } from "@/utils/format-shortcut";
import {
  buildRoomDirectory,
  directoryAgentById,
  roomDispatchForAgents,
  type RoomDirectoryAgent,
} from "@/rooms/directory";
import { localizeRoomError } from "@/rooms/errors";
import { MembersSheet } from "@/rooms/members-sheet";
import { NewRoomSheet } from "@/rooms/new-room-sheet";
import { RoomAvatar } from "@/rooms/room-avatar";
import { RoomComposer } from "@/rooms/room-composer";
import { RoomEditSheet } from "@/rooms/room-edit-sheet";
import { RoomList } from "@/rooms/room-list";
import { RoomTranscript } from "@/rooms/room-transcript";
import { roomDescription } from "@/rooms/state";
import {
  loadEarlierRoomMessages,
  loadMoreHostRooms,
  openRoomDetail,
  refreshHostRooms,
} from "@/rooms/sync";
import {
  storeRoomDeleted,
  storeRoomDetail,
  storeRoomMessage,
  storeRoomSummary,
  useHostRoomsState,
} from "@/rooms/store";
import {
  EMPTY_HOST_ROOMS_UI,
  setHostCompactDetail,
  setHostRoomQuery,
  setHostRoomSelection,
  setRoomDraft,
  setSelectedRoomHost,
  useRoomsUiState,
} from "@/rooms/ui-store";
import { setViewingRoom } from "@/rooms/viewing";

const ThemedPause = withUnistyles(Pause);
const ThemedPencil = withUnistyles(Pencil);
const ThemedPlay = withUnistyles(Play);
const ThemedTrash = withUnistyles(Trash2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const NO_SHORTCUT: ShortcutKey[] = [];

interface RoomsSearchParams {
  serverId?: string;
  roomId?: string;
  new?: string;
}

function requestedHostIdFor(
  params: RoomsSearchParams,
  persistedHostId: string | null,
): string | null {
  if (persistedHostId) return persistedHostId;
  if (typeof params.serverId === "string" && params.serverId) return params.serverId;
  return null;
}

function resolveRoomsHostId(
  hosts: ReadonlyArray<{ serverId: string }>,
  requestedHostId: string | null,
): string | null {
  if (hosts.length === 0) return null;
  return (
    hosts.find((entry) => entry.serverId === requestedHostId)?.serverId ??
    hosts[0]?.serverId ??
    null
  );
}

function routeSelectionFor(params: RoomsSearchParams) {
  return {
    routeHost: typeof params.serverId === "string" && params.serverId ? params.serverId : null,
    routeRoomId: typeof params.roomId === "string" && params.roomId ? params.roomId : null,
  };
}

function resolveNewRoomDisabledReason(
  connected: boolean,
  supportsRooms: boolean,
  t: ReturnType<typeof useTranslation>["t"],
): string | null {
  if (!connected) return t("rooms.offlineBody");
  if (!supportsRooms) return t("rooms.unsupportedBody");
  return null;
}

function useRoomsHostPersistence(hostId: string | null, selectedHostId: string | null): void {
  useEffect(() => {
    if (hostId && selectedHostId !== hostId) setSelectedRoomHost(hostId);
  }, [hostId, selectedHostId]);
}

function useRoomsRouteSelection(
  params: RoomsSearchParams,
  hostId: string | null,
  setEngagedRoom: (value: { serverId: string; roomId: string } | null) => void,
  setNewOpen: (open: boolean) => void,
  setActionError: (value: string | null) => void,
): void {
  const routeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const { routeHost, routeRoomId } = routeSelectionFor(params);
    const routeKey = `${routeHost ?? ""}|${routeRoomId ?? ""}|${params.new ?? ""}`;
    if (routeKeyRef.current === routeKey) return;
    if (routeRoomId && !routeHost && !hostId) return;
    if (routeHost) setSelectedRoomHost(routeHost);
    routeKeyRef.current = routeKey;
    if (params.new === "1") setNewOpen(true);
    if (!routeRoomId) return;
    const targetHost = routeHost ?? hostId;
    if (!targetHost) return;
    setHostRoomSelection(targetHost, routeRoomId, { compactDetail: true });
    setEngagedRoom({ serverId: targetHost, roomId: routeRoomId });
    setActionError(null);
  }, [hostId, params, setActionError, setEngagedRoom, setNewOpen]);
}

function useRoomsPreviewSelection(input: {
  hostId: string | null;
  isCompact: boolean;
  status: string;
  selectedRoomId: string | null;
  filteredRooms: RoomSummary[];
}): void {
  useEffect(() => {
    if (
      !input.hostId ||
      input.isCompact ||
      input.status !== "ready" ||
      input.selectedRoomId ||
      !input.filteredRooms[0]
    ) {
      return;
    }
    setHostRoomSelection(input.hostId, input.filteredRooms[0].id, { compactDetail: false });
  }, [input.filteredRooms, input.hostId, input.isCompact, input.selectedRoomId, input.status]);
}

function useRoomsDetailEffects(input: {
  client: DaemonClient | null;
  hostId: string | null;
  selectedRoomId: string | null;
  supportsRooms: boolean;
  engaged: boolean;
  compactDetail: boolean;
  isCompact: boolean;
  engagedRoom: { serverId: string; roomId: string } | null;
  setEngagedRoom: (value: { serverId: string; roomId: string } | null) => void;
}): void {
  const {
    client,
    hostId,
    selectedRoomId,
    supportsRooms,
    engaged,
    compactDetail,
    isCompact,
    engagedRoom,
    setEngagedRoom,
  } = input;
  useEffect(() => {
    if (!engagedRoom) return;
    if (engagedRoom.serverId !== hostId || engagedRoom.roomId !== selectedRoomId) {
      setEngagedRoom(null);
    }
  }, [engagedRoom, hostId, selectedRoomId, setEngagedRoom]);

  useEffect(() => {
    if (!client || !hostId || !selectedRoomId || !supportsRooms) return;
    void openRoomDetail({
      client,
      serverId: hostId,
      roomId: selectedRoomId,
      markSeen: engaged,
    });
  }, [client, engaged, hostId, selectedRoomId, supportsRooms]);

  useEffect(() => {
    const visible = Boolean(hostId && selectedRoomId) && (!isCompact || compactDetail);
    if (visible && hostId && selectedRoomId) {
      setViewingRoom(hostId, selectedRoomId, engaged);
    } else {
      setViewingRoom(null, null);
    }
    return () => setViewingRoom(null, null);
  }, [compactDetail, engaged, hostId, isCompact, selectedRoomId]);
}

export function RoomsScreen() {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.screen} />;
  return <RoomsScreenContent />;
}

function RoomsScreenContent() {
  const model = useRoomsScreenModel();
  return <RoomsScreenView model={model} />;
}

function useRoomsScreenModel() {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string; roomId?: string; new?: string }>();
  const hosts = useHosts();
  const roomsUi = useRoomsUiState();
  const requestedHostId = requestedHostIdFor(params, roomsUi.selectedHostId);
  const hostId = resolveRoomsHostId(hosts, requestedHostId);
  const host = hosts.find((entry) => entry.serverId === hostId) ?? null;
  const hostUi = hostId ? (roomsUi.hosts[hostId] ?? EMPTY_HOST_ROOMS_UI) : EMPTY_HOST_ROOMS_UI;
  const supportsRooms = useHostFeature(hostId, "rooms");
  const connected = useHostRuntimeIsConnected(hostId ?? "");
  const client = useHostRuntimeClient(hostId ?? "");
  const supportsRoomsDispatch = client?.supportsRoomsDispatch() === true;
  const roomsState = useHostRoomsState(hostId);
  const session = useSessionStore((state) => (hostId ? state.sessions[hostId] : undefined));
  const directory = useMemo(
    () =>
      buildRoomDirectory({
        agents: session?.agents.values() ?? [],
        workspaces: session?.workspaces ?? new Map(),
      }),
    [session],
  );
  const query = hostUi.query;
  const selectedRoomId = hostUi.selectedRoomId;
  const compactDetail = hostUi.compactDetail;
  const [membersOpen, setMembersOpen] = useState(false);
  const [membersFocusAgentId, setMembersFocusAgentId] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(params.new === "1");
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [engagedRoom, setEngagedRoom] = useState<{ serverId: string; roomId: string } | null>(null);
  const engaged = Boolean(
    engagedRoom && engagedRoom.serverId === hostId && engagedRoom.roomId === selectedRoomId,
  );

  const filteredRooms = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return roomsState.rooms;
    return roomsState.rooms.filter((room) => roomMatches(room, needle));
  }, [query, roomsState.rooms]);

  const selectedRoom = roomsState.rooms.find((room) => room.id === selectedRoomId) ?? null;
  const detailState = selectedRoomId ? roomsState.details[selectedRoomId] : undefined;
  const detail = detailState?.room ?? null;
  const hostLabel = host?.label ?? hostId ?? "";
  const hostFilterHosts = useMemo(
    () => hosts.map((entry) => ({ serverId: entry.serverId, label: entry.label })),
    [hosts],
  );
  const draft = selectedRoomId ? (hostUi.drafts[selectedRoomId] ?? "") : "";
  const draftRoomIds = useMemo(
    () =>
      new Set(
        Object.entries(hostUi.drafts)
          .filter(([, value]) => value.trim().length > 0)
          .map(([roomId]) => roomId),
      ),
    [hostUi.drafts],
  );

  useRoomsHostPersistence(hostId, roomsUi.selectedHostId);
  useRoomsRouteSelection(params, hostId, setEngagedRoom, setNewOpen, setActionError);
  useRoomsPreviewSelection({
    hostId,
    isCompact,
    status: roomsState.status,
    selectedRoomId,
    filteredRooms,
  });
  useRoomsDetailEffects({
    client,
    hostId,
    selectedRoomId,
    supportsRooms,
    engaged,
    compactDetail,
    isCompact,
    engagedRoom,
    setEngagedRoom,
  });

  useEffect(() => {
    setActionError(null);
  }, [hostId, selectedRoomId]);

  const selectRoom = useCallback(
    (roomId: string) => {
      if (!hostId) return;
      setHostRoomSelection(hostId, roomId, { compactDetail: true });
      setEngagedRoom({ serverId: hostId, roomId });
      setActionError(null);
      setMembersOpen(false);
      setMembersFocusAgentId(null);
      setEditOpen(false);
    },
    [hostId],
  );

  const selectHost = useCallback((serverId: string) => {
    setSelectedRoomHost(serverId);
    setActionError(null);
    setMembersOpen(false);
    setMembersFocusAgentId(null);
    setEditOpen(false);
  }, []);

  const updateQuery = useCallback(
    (value: string) => {
      if (hostId) setHostRoomQuery(hostId, value);
    },
    [hostId],
  );
  const updateDraft = useCallback(
    (value: string) => {
      if (hostId && selectedRoomId) setRoomDraft(hostId, selectedRoomId, value);
    },
    [hostId, selectedRoomId],
  );
  const engageSelectedRoom = useCallback(() => {
    if (!hostId || !selectedRoomId) return;
    setEngagedRoom({ serverId: hostId, roomId: selectedRoomId });
  }, [hostId, selectedRoomId]);

  const openNew = useCallback(() => {
    setActionError(null);
    setEditOpen(false);
    setNewOpen(true);
  }, []);
  const closeNew = useCallback(() => {
    setActionError(null);
    setNewOpen(false);
  }, []);
  const openMembers = useCallback((agentId?: string) => {
    setActionError(null);
    setEditOpen(false);
    setMembersFocusAgentId(agentId ?? null);
    setMembersOpen(true);
  }, []);
  const closeMembers = useCallback(() => {
    setActionError(null);
    setMembersOpen(false);
    setMembersFocusAgentId(null);
  }, []);
  const openEdit = useCallback(() => {
    setActionError(null);
    setMembersOpen(false);
    setMembersFocusAgentId(null);
    setEditOpen(true);
  }, []);
  const closeEdit = useCallback(() => {
    setActionError(null);
    setEditOpen(false);
  }, []);
  const closeCompactDetail = useCallback(() => {
    if (hostId) setHostCompactDetail(hostId, false);
    setActionError(null);
    setMembersOpen(false);
    setMembersFocusAgentId(null);
    setEditOpen(false);
  }, [hostId]);

  const createRoom = useCallback(
    async (input: { name: string; memberAgentIds: string[] }) => {
      if (!client || !hostId) throw new Error(t("rooms.errors.generic"));
      setCreating(true);
      setActionError(null);
      try {
        // With no initial sessions, borrow the first available session so @dispatch can start now.
        const firstAgent = input.memberAgentIds[0]
          ? directoryAgentById(directory, input.memberAgentIds[0])
          : directory.find((agent) => !agent.dispatch);
        const dispatch = client.supportsRoomsDispatch()
          ? roomDispatchForAgents(firstAgent ? [firstAgent] : [])
          : undefined;
        const room = await client.createRoom({
          name: input.name,
          memberAgentIds: input.memberAgentIds,
          ...(dispatch !== undefined ? { dispatch } : {}),
        });
        storeRoomDetail(hostId, room);
        setNewOpen(false);
        setHostRoomSelection(hostId, room.id, { compactDetail: true });
        setEngagedRoom({ serverId: hostId, roomId: room.id });
      } finally {
        setCreating(false);
      }
    },
    [client, directory, hostId, t],
  );

  const saveRoomEdit = useCallback(
    async (input: { name: string; description: string }) => {
      if (!client || !hostId || !selectedRoom) throw new Error(t("rooms.errors.generic"));
      const description = input.description.trim();
      const updated = await client.updateRoom({
        roomId: selectedRoom.id,
        name: input.name,
        description: description ? description : null,
        ...(selectedRoom.revision !== undefined ? { expectedRevision: selectedRoom.revision } : {}),
      });
      storeRoomSummary(hostId, updated);
      setEditOpen(false);
    },
    [client, hostId, selectedRoom, t],
  );

  const togglePause = useCallback(async () => {
    if (!client || !hostId || !selectedRoom) return;
    setActionError(null);
    try {
      const room = await client.setRoomPaused({
        roomId: selectedRoom.id,
        paused: selectedRoom.paused !== "manual",
      });
      storeRoomSummary(hostId, room);
    } catch (error) {
      setActionError(localizeRoomError(error, t));
    }
  }, [client, hostId, selectedRoom, t]);

  const deleteRoom = useCallback(async () => {
    if (!client || !hostId || !selectedRoom) return;
    const confirmed = await confirmDialog({
      title: t("rooms.deleteTitle"),
      message: t("rooms.deleteMessage", { name: selectedRoom.name }),
      confirmLabel: t("rooms.deleteConfirm"),
      cancelLabel: t("rooms.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    setActionError(null);
    try {
      await client.deleteRoom(selectedRoom.id);
      storeRoomDeleted(hostId, selectedRoom.id);
      setMembersOpen(false);
      setMembersFocusAgentId(null);
      setEditOpen(false);
    } catch (error) {
      setActionError(localizeRoomError(error, t));
    }
  }, [client, hostId, selectedRoom, t]);

  const retryLoad = useCallback(() => {
    setActionError(null);
    if (client && hostId) void refreshHostRooms({ client, serverId: hostId });
  }, [client, hostId]);

  const retryDetail = useCallback(() => {
    setActionError(null);
    if (client && hostId && selectedRoomId) {
      void openRoomDetail({
        client,
        serverId: hostId,
        roomId: selectedRoomId,
        markSeen: false,
      });
    }
  }, [client, hostId, selectedRoomId]);

  const handleSend = useCallback(
    async (text: string) => {
      if (!client || !hostId || !detail) return;
      setActionError(null);
      const posted = await client.postRoomMessage({ roomId: detail.id, text });
      storeRoomMessage(hostId, {
        roomId: posted.room.id,
        message: posted.message,
        room: posted.room,
      });
      if (!engaged) {
        setEngagedRoom({ serverId: hostId, roomId: detail.id });
      }
    },
    [client, detail, engaged, hostId],
  );

  const handleLoadEarlier = useCallback(() => {
    if (!client || !hostId || !detail) return;
    setActionError(null);
    void loadEarlierRoomMessages({ client, serverId: hostId, roomId: detail.id }).catch((error) => {
      setActionError(localizeRoomError(error, t));
    });
  }, [client, detail, hostId, t]);

  const loadMore = useCallback(async () => {
    if (!client || !hostId) return;
    setActionError(null);
    try {
      await loadMoreHostRooms({ client, serverId: hostId });
    } catch (error) {
      setActionError(localizeRoomError(error, t));
    }
  }, [client, hostId, t]);

  const handleAddMember = useCallback(
    async (agentId: string) => {
      if (!client || !hostId || !selectedRoom) return;
      setActionError(null);
      const room = await client.addRoomMember({ roomId: selectedRoom.id, agentId });
      storeRoomSummary(hostId, room);
    },
    [client, hostId, selectedRoom],
  );

  const handleRemoveMember = useCallback(
    async (agentId: string) => {
      if (!client || !hostId || !selectedRoom) return;
      setActionError(null);
      const room = await client.removeRoomMember({ roomId: selectedRoom.id, agentId });
      storeRoomSummary(hostId, room);
    },
    [client, hostId, selectedRoom],
  );

  return {
    t,
    isCompact,
    insets,
    hosts,
    hostId,
    connected,
    supportsRooms,
    supportsRoomsDispatch,
    client,
    roomsState,
    directory,
    query,
    setQuery: updateQuery,
    selectedRoomId,
    compactDetail,
    draft,
    draftRoomIds,
    membersOpen,
    membersFocusAgentId,
    editOpen,
    newOpen,
    creating,
    actionError,
    setActionError,
    filteredRooms,
    selectedRoom,
    detailState,
    detail,
    hostLabel,
    hostFilterHosts,
    selectRoom,
    selectHost,
    updateDraft,
    engageSelectedRoom,
    openNew,
    closeNew,
    openMembers,
    closeMembers,
    openEdit,
    closeEdit,
    closeCompactDetail,
    createRoom,
    saveRoomEdit,
    retryLoad,
    retryDetail,
    handlePausePress: () => void togglePause(),
    handleDeletePress: () => void deleteRoom(),
    handleSend,
    handleLoadEarlier,
    loadMore,
    handleAddMember,
    handleRemoveMember,
  };
}

function RoomsScreenView({ model }: { model: ReturnType<typeof useRoomsScreenModel> }) {
  const {
    t,
    isCompact,
    insets,
    hosts,
    hostId,
    connected,
    supportsRooms,
    supportsRoomsDispatch,
    client,
    roomsState,
    directory,
    query,
    setQuery,
    selectedRoomId,
    compactDetail,
    draft,
    draftRoomIds,
    membersOpen,
    membersFocusAgentId,
    editOpen,
    newOpen,
    creating,
    actionError,
    setActionError,
    filteredRooms,
    selectedRoom,
    detailState,
    detail,
    hostLabel,
    hostFilterHosts,
    selectRoom,
    selectHost,
    updateDraft,
    engageSelectedRoom,
    openNew,
    closeNew,
    openMembers,
    closeMembers,
    openEdit,
    closeEdit,
    closeCompactDetail,
    createRoom,
    saveRoomEdit,
    retryLoad,
    retryDetail,
    handlePausePress,
    handleDeletePress,
    handleSend,
    handleLoadEarlier,
    loadMore,
    handleAddMember,
    handleRemoveMember,
  } = model;
  const flags = roomsScreenFlags({
    hostId,
    connected,
    supportsRooms,
    status: roomsState.status,
    roomCount: roomsState.rooms.length,
    query,
    filteredCount: filteredRooms.length,
    isCompact,
    compactDetail,
  });
  const newRoomDisabled = !connected || !supportsRooms || !hostId;
  const newRoomReason = resolveNewRoomDisabledReason(connected, supportsRooms, t);
  const dismissActionError = useCallback(() => setActionError(null), [setActionError]);
  const headerRight = (
    <RoomsHeaderActions
      hostsCount={hosts.length}
      hostFilterHosts={hostFilterHosts}
      hostId={hostId}
      isCompact={isCompact}
      query={query}
      onQueryChange={setQuery}
      onSelectHost={selectHost}
      onNewRoom={openNew}
      newRoomDisabled={newRoomDisabled}
      newRoomDisabledReason={newRoomReason}
    />
  );
  const compactActions = (
    <RoomsCompactActions
      canEdit={supportsRoomsDispatch}
      paused={selectedRoom?.paused === "manual"}
      onEdit={openEdit}
      onPause={handlePausePress}
      onDelete={handleDeletePress}
    />
  );

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { paddingBottom: insets.bottom }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      testID="rooms-screen"
    >
      <RoomsScreenHeader
        isCompact={isCompact}
        compactDetail={compactDetail}
        selectedRoom={selectedRoom}
        title={t("rooms.title")}
        pausedLabel={t("rooms.paused")}
        hostLabel={hostLabel}
        headerRight={flags.showHeaderActions ? headerRight : null}
        compactActions={selectedRoom ? compactActions : null}
        onBack={closeCompactDetail}
      />

      {flags.showListHeader ? (
        <RoomsHostLine
          connected={connected}
          hostLabel={hostLabel}
          offlineReason={connected ? null : t("rooms.offlineBody")}
          showHostFilter={isCompact && hosts.length > 1}
          hostFilterHosts={hostFilterHosts}
          hostId={hostId}
          onSelectHost={selectHost}
        />
      ) : null}

      <RoomsCompactSearch
        visible={flags.showCompactSearch}
        query={query}
        onQueryChange={setQuery}
      />

      {actionError ? (
        <View style={styles.alertWrap}>
          <Alert
            variant="error"
            size="sm"
            title={t("rooms.actionFailed")}
            description={actionError}
            testID="rooms-action-error"
          >
            <Button variant="outline" size="sm" onPress={dismissActionError}>
              {t("rooms.dismiss")}
            </Button>
          </Alert>
        </View>
      ) : null}

      <RoomsMain
        showNoHost={flags.showNoHost}
        showOffline={flags.showOffline}
        showUnsupported={flags.showUnsupported}
        status={roomsState.status}
        error={roomsState.error}
        isCompact={isCompact}
        compactDetail={compactDetail}
        showEmpty={flags.showEmpty}
        showNoSearch={flags.showNoSearch}
        filteredRooms={filteredRooms}
        draftRoomIds={draftRoomIds}
        nextCursor={roomsState.nextCursor}
        loadingMore={roomsState.loadingMore}
        selectedRoomId={selectedRoomId}
        selectedRoom={selectedRoom}
        detail={detail}
        detailStatus={detailState?.status}
        detailError={detailState?.error}
        activities={detailState?.activities ?? []}
        loadingEarlier={detailState?.loadingEarlier ?? false}
        draft={draft}
        connected={connected}
        hostId={hostId}
        client={client}
        directory={directory}
        canEdit={supportsRoomsDispatch}
        onRetry={retryLoad}
        onRetryDetail={retryDetail}
        onSelectRoom={selectRoom}
        onLoadMore={loadMore}
        onNewRoom={openNew}
        onPause={handlePausePress}
        onEdit={openEdit}
        onDelete={handleDeletePress}
        onOpenMembers={openMembers}
        onLoadEarlier={handleLoadEarlier}
        onDraftChange={updateDraft}
        onEngage={engageSelectedRoom}
        onSend={handleSend}
      />

      <RoomsSheets
        selectedRoom={selectedRoom}
        hostId={hostId}
        hostLabel={hostLabel}
        directory={directory}
        membersOpen={membersOpen}
        membersFocusAgentId={membersFocusAgentId}
        editOpen={editOpen}
        newOpen={newOpen}
        creating={creating}
        connected={connected}
        supportsRoomsDispatch={supportsRoomsDispatch}
        onCloseMembers={closeMembers}
        onAddMember={handleAddMember}
        onRemoveMember={handleRemoveMember}
        onCloseEdit={closeEdit}
        onSaveEdit={saveRoomEdit}
        onCloseNew={closeNew}
        onCreate={createRoom}
      />
    </KeyboardAvoidingView>
  );
}

function roomsScreenFlags(input: {
  hostId: string | null;
  connected: boolean;
  supportsRooms: boolean;
  status: string;
  roomCount: number;
  query: string;
  filteredCount: number;
  isCompact: boolean;
  compactDetail: boolean;
}) {
  const showNoHost = !input.hostId;
  const showUnsupported = Boolean(input.hostId) && input.connected && !input.supportsRooms;
  const showOffline = Boolean(input.hostId) && !input.connected;
  const ready = input.status === "ready";
  return {
    showNoHost,
    showUnsupported,
    showOffline,
    showEmpty: ready && input.roomCount === 0 && !input.query,
    showNoSearch: ready && input.query.trim() !== "" && input.filteredCount === 0,
    showListHeader: Boolean(input.hostId) && (!input.isCompact || !input.compactDetail),
    showHeaderActions: !showUnsupported && !showNoHost,
    showCompactSearch: input.isCompact && !input.compactDetail && Boolean(input.hostId),
  };
}

function RoomsCompactSearch({
  visible,
  query,
  onQueryChange,
}: {
  visible: boolean;
  query: string;
  onQueryChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  if (!visible) return null;
  return (
    <View style={styles.compactSearch}>
      <SearchField
        value={query}
        onChangeText={onQueryChange}
        placeholder={t("rooms.searchPlaceholder")}
        accessibilityLabel={t("rooms.searchLabel")}
        clearAccessibilityLabel={t("rooms.close")}
        fullWidth
        testID="rooms-search-compact"
      />
    </View>
  );
}

function RoomsSheets({
  selectedRoom,
  hostId,
  hostLabel,
  directory,
  membersOpen,
  membersFocusAgentId,
  editOpen,
  newOpen,
  creating,
  connected,
  supportsRoomsDispatch,
  onCloseMembers,
  onAddMember,
  onRemoveMember,
  onCloseEdit,
  onSaveEdit,
  onCloseNew,
  onCreate,
}: {
  selectedRoom: RoomSummary | null;
  hostId: string | null;
  hostLabel: string;
  directory: RoomDirectoryAgent[];
  membersOpen: boolean;
  membersFocusAgentId: string | null;
  editOpen: boolean;
  newOpen: boolean;
  creating: boolean;
  connected: boolean;
  supportsRoomsDispatch: boolean;
  onCloseMembers: () => void;
  onAddMember: (agentId: string) => Promise<void>;
  onRemoveMember: (agentId: string) => Promise<void>;
  onCloseEdit: () => void;
  onSaveEdit: (input: { name: string; description: string }) => Promise<void>;
  onCloseNew: () => void;
  onCreate: (input: { name: string; memberAgentIds: string[] }) => Promise<void>;
}) {
  return (
    <>
      {selectedRoom && hostId ? (
        <>
          <MembersSheet
            visible={membersOpen}
            serverId={hostId}
            hostLabel={hostLabel}
            roomName={selectedRoom.name}
            focusAgentId={membersFocusAgentId}
            members={selectedRoom.members}
            directory={directory}
            mutationsDisabled={!connected}
            onClose={onCloseMembers}
            onAdd={onAddMember}
            onRemove={onRemoveMember}
          />
          {supportsRoomsDispatch ? (
            <RoomEditSheet
              visible={editOpen}
              roomId={selectedRoom.id}
              roomName={selectedRoom.name}
              description={roomDescription(selectedRoom) ?? ""}
              hostLabel={hostLabel}
              offline={!connected}
              onClose={onCloseEdit}
              onSave={onSaveEdit}
            />
          ) : null}
        </>
      ) : null}
      <NewRoomSheet
        visible={newOpen}
        hostLabel={hostLabel}
        directory={directory}
        dispatchSupported={supportsRoomsDispatch}
        creating={creating}
        offline={!connected}
        onClose={onCloseNew}
        onCreate={onCreate}
      />
    </>
  );
}

function RoomsScreenHeader({
  isCompact,
  compactDetail,
  selectedRoom,
  title,
  pausedLabel,
  hostLabel,
  headerRight,
  compactActions,
  onBack,
}: {
  isCompact: boolean;
  compactDetail: boolean;
  selectedRoom: RoomSummary | null;
  title: string;
  pausedLabel: string;
  hostLabel: string;
  headerRight: ReactNode;
  compactActions: ReactNode;
  onBack: () => void;
}) {
  if (isCompact && compactDetail && selectedRoom) {
    return (
      <RoomsCompactDetailHeader
        room={selectedRoom}
        pausedLabel={pausedLabel}
        hostLabel={hostLabel}
        compactActions={compactActions}
        onBack={onBack}
      />
    );
  }
  return <MenuHeader title={title} rightContent={headerRight} />;
}

function RoomsCompactDetailHeader({
  room,
  pausedLabel,
  hostLabel,
  compactActions,
  onBack,
}: {
  room: RoomSummary;
  pausedLabel: string;
  hostLabel: string;
  compactActions: ReactNode;
  onBack: () => void;
}) {
  const paused = room.paused === "manual";
  return (
    <CompactHeader
      navigation="back"
      title={room.name}
      onBack={onBack}
      subtitle={paused ? pausedLabel : hostLabel}
      actions={compactActions}
    />
  );
}

function RoomsHeaderActions({
  hostsCount,
  hostFilterHosts,
  hostId,
  isCompact,
  query,
  onQueryChange,
  onSelectHost,
  onNewRoom,
  newRoomDisabled,
  newRoomDisabledReason,
}: {
  hostsCount: number;
  hostFilterHosts: Array<{ serverId: string; label: string }>;
  hostId: string | null;
  isCompact: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onSelectHost: (serverId: string) => void;
  onNewRoom: () => void;
  newRoomDisabled: boolean;
  newRoomDisabledReason: string | null;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.headerRight}>
      {!isCompact && hostsCount > 1 ? (
        <HostFilter
          hosts={hostFilterHosts}
          selectedHost={hostId ?? ""}
          onSelectHost={onSelectHost}
          includeAllHost={false}
        />
      ) : null}
      {!isCompact ? (
        <View style={styles.searchWrap}>
          <SearchField
            value={query}
            onChangeText={onQueryChange}
            placeholder={t("rooms.searchPlaceholder")}
            accessibilityLabel={t("rooms.searchLabel")}
            clearAccessibilityLabel={t("rooms.close")}
            fullWidth
            testID="rooms-search"
          />
        </View>
      ) : null}
      <Button
        variant="default"
        onPress={onNewRoom}
        disabled={newRoomDisabled}
        accessibilityHint={newRoomDisabledReason ?? undefined}
        testID="rooms-new"
      >
        {t("rooms.newRoom")}
      </Button>
    </View>
  );
}

function RoomsCompactActions({
  canEdit,
  paused,
  onEdit,
  onPause,
  onDelete,
}: {
  canEdit: boolean;
  paused: boolean;
  onEdit: () => void;
  onPause: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const pauseLabel = paused ? t("rooms.resume") : t("rooms.pause");
  return (
    <View style={styles.headerRight}>
      {canEdit ? (
        <HeaderToggleButton
          tooltipLabel={t("rooms.editRoom")}
          tooltipKeys={NO_SHORTCUT}
          tooltipSide="bottom"
          onPress={onEdit}
          accessibilityLabel={t("rooms.editRoom")}
          testID="rooms-edit"
        >
          <ThemedPencil size={16} uniProps={mutedIcon} />
        </HeaderToggleButton>
      ) : null}
      <HeaderToggleButton
        tooltipLabel={pauseLabel}
        tooltipKeys={NO_SHORTCUT}
        tooltipSide="bottom"
        onPress={onPause}
        accessibilityLabel={pauseLabel}
        testID="rooms-pause"
      >
        {paused ? (
          <ThemedPlay size={16} uniProps={mutedIcon} />
        ) : (
          <ThemedPause size={16} uniProps={mutedIcon} />
        )}
      </HeaderToggleButton>
      <HeaderToggleButton
        tooltipLabel={t("rooms.deleteRoom")}
        tooltipKeys={NO_SHORTCUT}
        tooltipSide="bottom"
        onPress={onDelete}
        accessibilityLabel={t("rooms.deleteRoom")}
        testID="rooms-delete"
      >
        <ThemedTrash size={16} uniProps={mutedIcon} />
      </HeaderToggleButton>
    </View>
  );
}

function RoomsHostLine({
  connected,
  hostLabel,
  offlineReason,
  showHostFilter,
  hostFilterHosts,
  hostId,
  onSelectHost,
}: {
  connected: boolean;
  hostLabel: string;
  offlineReason: string | null;
  showHostFilter: boolean;
  hostFilterHosts: Array<{ serverId: string; label: string }>;
  hostId: string | null;
  onSelectHost: (serverId: string) => void;
}) {
  return (
    <View style={styles.hostLine}>
      <View style={[styles.hostDot, connected ? styles.hostDotOnline : styles.hostDotOffline]} />
      <Text style={styles.hostLabel} numberOfLines={1}>
        {hostLabel}
        {offlineReason ? ` · ${offlineReason}` : ""}
      </Text>
      {showHostFilter ? (
        <HostFilter
          hosts={hostFilterHosts}
          selectedHost={hostId ?? ""}
          onSelectHost={onSelectHost}
          includeAllHost={false}
        />
      ) : null}
    </View>
  );
}

function RoomsMain({
  showNoHost,
  showOffline,
  showUnsupported,
  status,
  error,
  isCompact,
  compactDetail,
  showEmpty,
  showNoSearch,
  filteredRooms,
  draftRoomIds,
  nextCursor,
  loadingMore,
  selectedRoomId,
  selectedRoom,
  detail,
  detailStatus,
  detailError,
  activities,
  loadingEarlier,
  draft,
  connected,
  hostId,
  client,
  directory,
  canEdit,
  onRetry,
  onRetryDetail,
  onSelectRoom,
  onLoadMore,
  onNewRoom,
  onEdit,
  onPause,
  onDelete,
  onOpenMembers,
  onLoadEarlier,
  onDraftChange,
  onEngage,
  onSend,
}: {
  showNoHost: boolean;
  showOffline: boolean;
  showUnsupported: boolean;
  status: string;
  error: string | null;
  isCompact: boolean;
  compactDetail: boolean;
  showEmpty: boolean;
  showNoSearch: boolean;
  filteredRooms: RoomSummary[];
  draftRoomIds: ReadonlySet<string>;
  nextCursor: string | null;
  loadingMore: boolean;
  selectedRoomId: string | null;
  selectedRoom: RoomSummary | null;
  detail: RoomDetail | null;
  detailStatus?: string;
  detailError?: string | null;
  activities: RoomActivity[];
  loadingEarlier: boolean;
  draft: string;
  connected: boolean;
  hostId: string | null;
  client: DaemonClient | null;
  directory: RoomDirectoryAgent[];
  canEdit: boolean;
  onRetry: () => void;
  onRetryDetail: () => void;
  onSelectRoom: (roomId: string) => void;
  onLoadMore: () => void;
  onNewRoom: () => void;
  onEdit: () => void;
  onPause: () => void;
  onDelete: () => void;
  onOpenMembers: (agentId?: string) => void;
  onLoadEarlier: () => void;
  onDraftChange: (value: string) => void;
  onEngage: () => void;
  onSend: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (showNoHost) {
    return (
      <EmptyState
        title={t("rooms.noHostTitle")}
        body={t("rooms.noHostBody")}
        testID="rooms-no-host"
      />
    );
  }
  if (showOffline) {
    return (
      <EmptyState
        title={t("rooms.offlineTitle")}
        body={t("rooms.offlineBody")}
        testID="rooms-offline"
      />
    );
  }
  if (showUnsupported) {
    return (
      <EmptyState
        title={t("rooms.unsupportedTitle")}
        body={t("rooms.unsupportedBody")}
        testID="rooms-unsupported"
      />
    );
  }
  if (status === "loading" || status === "idle") {
    return (
      <View style={styles.center} testID="rooms-loading">
        <LoadingSpinner color={styles.spinner.color} />
        <Text style={styles.muted}>{t("rooms.loading")}</Text>
      </View>
    );
  }
  if (status === "error") {
    return (
      <View style={styles.center} testID="rooms-error">
        <Text style={styles.emptyTitle}>{t("rooms.loadFailed")}</Text>
        <Text style={styles.muted}>{error}</Text>
        <Button variant="secondary" onPress={onRetry}>
          {t("rooms.retry")}
        </Button>
      </View>
    );
  }
  return (
    <View style={styles.body}>
      {!isCompact || !compactDetail ? (
        <RoomsListPane
          isCompact={isCompact}
          showNoSearch={showNoSearch}
          rooms={filteredRooms}
          draftRoomIds={draftRoomIds}
          nextCursor={nextCursor}
          loadingMore={loadingMore}
          selectedRoomId={selectedRoomId}
          onSelect={onSelectRoom}
          onLoadMore={onLoadMore}
        />
      ) : null}
      {!isCompact || compactDetail ? (
        <RoomsDetailPane
          isCompact={isCompact}
          showEmpty={showEmpty}
          selectedRoom={selectedRoom}
          detail={detail}
          detailStatus={detailStatus}
          detailError={detailError}
          activities={activities}
          loadingEarlier={loadingEarlier}
          draft={draft}
          connected={connected}
          hostId={hostId}
          client={client}
          directory={directory}
          canEdit={canEdit}
          onNewRoom={onNewRoom}
          onEdit={onEdit}
          onPause={onPause}
          onDelete={onDelete}
          onOpenMembers={onOpenMembers}
          onLoadEarlier={onLoadEarlier}
          onRetryDetail={onRetryDetail}
          onDraftChange={onDraftChange}
          onEngage={onEngage}
          onSend={onSend}
        />
      ) : null}
    </View>
  );
}

function RoomsListPane({
  isCompact,
  showNoSearch,
  rooms,
  draftRoomIds,
  nextCursor,
  loadingMore,
  selectedRoomId,
  onSelect,
  onLoadMore,
}: {
  isCompact: boolean;
  showNoSearch: boolean;
  rooms: RoomSummary[];
  draftRoomIds: ReadonlySet<string>;
  nextCursor: string | null;
  loadingMore: boolean;
  selectedRoomId: string | null;
  onSelect: (roomId: string) => void;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation();
  const requestedCursorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!loadingMore) requestedCursorRef.current = null;
  }, [loadingMore]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      if (
        !nextCursor ||
        loadingMore ||
        requestedCursorRef.current === nextCursor ||
        contentOffset.y + layoutMeasurement.height < contentSize.height - 160
      ) {
        return;
      }
      requestedCursorRef.current = nextCursor;
      onLoadMore();
    },
    [loadingMore, nextCursor, onLoadMore],
  );

  return (
    <View style={[styles.listPane, isCompact ? styles.listPaneCompact : null]}>
      <View style={styles.listHead}>
        <Text style={styles.listHeadLabel}>{t("rooms.allRooms")}</Text>
        <Text style={styles.muted}>{t("rooms.sameHost")}</Text>
      </View>
      {showNoSearch ? (
        <EmptyState
          title={t("rooms.noSearchTitle")}
          body={t("rooms.noSearchBody")}
          testID="rooms-no-search"
        />
      ) : (
        <ScrollView
          style={styles.listScroll}
          contentContainerStyle={styles.listScrollContent}
          onScroll={handleScroll}
          scrollEventThrottle={16}
        >
          <RoomList
            rooms={rooms}
            selectedRoomId={selectedRoomId}
            draftRoomIds={draftRoomIds}
            emptyTitle={t("rooms.emptyListTitle")}
            emptyBody={t("rooms.emptyListBody")}
            onSelect={onSelect}
          />
          {nextCursor || loadingMore ? (
            <View style={styles.loadMoreWrap}>
              <Button
                variant="ghost"
                size="sm"
                onPress={onLoadMore}
                disabled={loadingMore}
                loading={loadingMore}
                testID="rooms-load-more"
              >
                {loadingMore ? t("rooms.loadingMoreRooms") : t("rooms.loadMoreRooms")}
              </Button>
            </View>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

function RoomsDetailPane({
  isCompact,
  showEmpty,
  selectedRoom,
  detail,
  detailStatus,
  detailError,
  activities,
  loadingEarlier,
  draft,
  connected,
  hostId,
  client,
  directory,
  canEdit,
  onNewRoom,
  onEdit,
  onPause,
  onDelete,
  onOpenMembers,
  onLoadEarlier,
  onRetryDetail,
  onDraftChange,
  onEngage,
  onSend,
}: {
  isCompact: boolean;
  showEmpty: boolean;
  selectedRoom: RoomSummary | null;
  detail: RoomDetail | null;
  detailStatus?: string;
  detailError?: string | null;
  activities: RoomActivity[];
  loadingEarlier: boolean;
  draft: string;
  connected: boolean;
  hostId: string | null;
  client: DaemonClient | null;
  directory: RoomDirectoryAgent[];
  canEdit: boolean;
  onNewRoom: () => void;
  onEdit: () => void;
  onPause: () => void;
  onDelete: () => void;
  onOpenMembers: (agentId?: string) => void;
  onLoadEarlier: () => void;
  onRetryDetail: () => void;
  onDraftChange: (value: string) => void;
  onEngage: () => void;
  onSend: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (showEmpty && !selectedRoom) {
    return (
      <View style={styles.detailPane}>
        <View style={styles.center} testID="rooms-empty-detail">
          <Text style={styles.emptyTitle}>{t("rooms.emptyDetailTitle")}</Text>
          <Text style={styles.muted}>{t("rooms.emptyDetailBody")}</Text>
          <Button variant="default" onPress={onNewRoom}>
            {t("rooms.newRoom")}
          </Button>
        </View>
      </View>
    );
  }
  if (!selectedRoom) {
    return (
      <View style={styles.detailPane}>
        <EmptyState
          title={t("rooms.selectRoomTitle")}
          body={t("rooms.selectRoomBody")}
          testID="rooms-select"
        />
      </View>
    );
  }
  return (
    <View style={styles.detailPane}>
      <RoomsDetailHeader
        isCompact={isCompact}
        room={selectedRoom}
        directory={directory}
        canEdit={canEdit}
        onEdit={onEdit}
        onPause={onPause}
        onDelete={onDelete}
        onOpenMembers={onOpenMembers}
      />
      {selectedRoom.paused === "manual" ? (
        <View style={styles.pauseBanner} testID="rooms-pause-banner">
          <Text style={styles.pauseText}>{t("rooms.pauseBanner")}</Text>
          <Button variant="ghost" onPress={onPause}>
            {t("rooms.resumeRoom")}
          </Button>
        </View>
      ) : null}
      <RoomsDetailBody
        detailStatus={detailStatus}
        detailError={detailError}
        detail={detail}
        hostId={hostId}
        directory={directory}
        activities={activities}
        loadingEarlier={loadingEarlier}
        onLoadEarlier={onLoadEarlier}
        onRetryDetail={onRetryDetail}
        onOpenMembers={onOpenMembers}
      />
      {detail && client && hostId ? (
        <RoomComposer
          key={`${hostId}:${detail.id}`}
          members={detail.members}
          directory={directory}
          paused={detail.paused === "manual"}
          disabled={!connected}
          draft={draft}
          onDraftChange={onDraftChange}
          onEngage={onEngage}
          onSend={onSend}
        />
      ) : null}
    </View>
  );
}

function RoomsDetailHeader({
  isCompact,
  room,
  directory,
  canEdit,
  onEdit,
  onPause,
  onDelete,
  onOpenMembers,
}: {
  isCompact: boolean;
  room: RoomSummary;
  directory: RoomDirectoryAgent[];
  canEdit: boolean;
  onEdit: () => void;
  onPause: () => void;
  onDelete: () => void;
  onOpenMembers: (agentId?: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.detailHead}>
      {!isCompact ? (
        <View style={styles.detailTitleRow}>
          <Text style={styles.detailTitle}>{room.name}</Text>
          <View style={styles.headerRight}>
            {canEdit ? (
              <HeaderToggleButton
                tooltipLabel={t("rooms.editRoom")}
                tooltipKeys={NO_SHORTCUT}
                tooltipSide="bottom"
                onPress={onEdit}
                accessibilityLabel={t("rooms.editRoom")}
                testID="rooms-edit"
              >
                <ThemedPencil size={16} uniProps={mutedIcon} />
              </HeaderToggleButton>
            ) : null}
            <Button
              variant="secondary"
              leftIcon={room.paused === "manual" ? Play : Pause}
              onPress={onPause}
              testID="rooms-pause"
            >
              {room.paused === "manual" ? t("rooms.resume") : t("rooms.pause")}
            </Button>
            <HeaderToggleButton
              tooltipLabel={t("rooms.deleteRoom")}
              tooltipKeys={NO_SHORTCUT}
              tooltipSide="bottom"
              onPress={onDelete}
              accessibilityLabel={t("rooms.deleteRoom")}
              testID="rooms-delete"
            >
              <ThemedTrash size={16} uniProps={mutedIcon} />
            </HeaderToggleButton>
          </View>
        </View>
      ) : null}
      <MemberStrip
        isCompact={isCompact}
        room={room}
        directory={directory}
        onOpenMembers={onOpenMembers}
        addLabel={t("rooms.addMembers")}
        pausedLabel={t("rooms.paused")}
      />
    </View>
  );
}

function RoomsDetailBody({
  detailStatus,
  detailError,
  detail,
  hostId,
  directory,
  activities,
  loadingEarlier,
  onLoadEarlier,
  onRetryDetail,
  onOpenMembers,
}: {
  detailStatus?: string;
  detailError?: string | null;
  detail: RoomDetail | null;
  hostId: string | null;
  directory: RoomDirectoryAgent[];
  activities: RoomActivity[];
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  onRetryDetail: () => void;
  onOpenMembers: () => void;
}) {
  const { t } = useTranslation();
  if (detailStatus === "loading" && !detail) {
    return (
      <View style={styles.center} testID="rooms-detail-loading">
        <LoadingSpinner color={styles.spinner.color} />
      </View>
    );
  }
  if (detailStatus === "error" && !detail) {
    return (
      <View style={styles.center} testID="rooms-detail-error">
        <Text style={styles.emptyTitle}>{t("rooms.loadFailed")}</Text>
        <Text style={styles.muted}>{detailError ?? t("rooms.detailLoadFailedBody")}</Text>
        <Button variant="default" onPress={onRetryDetail} testID="rooms-detail-retry">
          {t("rooms.retry")}
        </Button>
      </View>
    );
  }
  if (!detail || !hostId) return null;
  return (
    <View style={styles.transcriptWrap}>
      {detailStatus === "error" ? (
        <View style={styles.detailAlert}>
          <Alert
            variant="error"
            size="sm"
            title={t("rooms.detailRefreshFailed")}
            description={detailError ?? t("rooms.detailLoadFailedBody")}
            testID="rooms-detail-cached-error"
          >
            <Button variant="outline" size="sm" onPress={onRetryDetail} testID="rooms-detail-retry">
              {t("rooms.retry")}
            </Button>
          </Alert>
        </View>
      ) : null}
      {detailStatus === "loading" ? (
        <View style={styles.refreshing} testID="rooms-detail-refreshing">
          <LoadingSpinner size={14} color={styles.spinner.color} />
          <Text style={styles.muted}>{t("rooms.refreshing")}</Text>
        </View>
      ) : null}
      <RoomTranscript
        serverId={hostId}
        room={detail}
        directory={directory}
        activities={activities}
        loadingEarlier={loadingEarlier}
        onLoadEarlier={onLoadEarlier}
        onAddMembers={onOpenMembers}
      />
    </View>
  );
}

function roomMatches(room: RoomSummary, needle: string): boolean {
  if (room.name.toLowerCase().includes(needle)) return true;
  const description = roomDescription(room);
  if (description?.toLowerCase().includes(needle)) return true;
  return room.members.some(
    (member) =>
      memberDisplayHandle(member).toLowerCase().includes(needle) ||
      member.title.toLowerCase().includes(needle),
  );
}

function memberDisplayHandle(
  member: Pick<RoomSummary["members"][number], "handle" | "role">,
): string {
  return member.role === "dispatch" ? "dispatch" : member.handle;
}

function MemberStrip({
  isCompact,
  room,
  directory,
  onOpenMembers,
  addLabel,
  pausedLabel,
}: {
  isCompact: boolean;
  room: RoomSummary;
  directory: RoomDirectoryAgent[];
  onOpenMembers: (agentId?: string) => void;
  addLabel: string;
  pausedLabel: string;
}) {
  const { t } = useTranslation();
  const visible = room.members.slice(0, 4);
  const extra = room.members.length - visible.length;
  const openAllMembers = useCallback(() => onOpenMembers(), [onOpenMembers]);
  return (
    <View style={styles.memberStrip}>
      {isCompact ? (
        <View style={styles.memberAvatarStack}>
          {visible.map((member, index) => (
            <View
              key={member.agentId}
              style={[styles.memberAvatarFrame, index === 0 ? null : styles.memberAvatarOverlap]}
            >
              <RoomAvatar
                label={member.title || memberDisplayHandle(member)}
                seed={member.agentId}
                size={18}
              />
            </View>
          ))}
          <Text style={styles.memberCount}>
            {t("rooms.memberCount", { count: room.members.length })}
          </Text>
        </View>
      ) : (
        <>
          {visible.map((member) => (
            <MemberChip
              key={member.agentId}
              member={member}
              agent={directoryAgentById(directory, member.agentId)}
              onOpenMembers={onOpenMembers}
            />
          ))}
          {extra > 0 ? (
            <PressHighlight
              accessibilityRole="button"
              accessibilityLabel={t("rooms.openAllMembers", { name: room.name })}
              onPress={openAllMembers}
              highlightStyle={styles.memberChipHighlight}
              style={styles.memberChip}
            >
              <Text style={styles.memberChipText}>+{extra}</Text>
            </PressHighlight>
          ) : null}
        </>
      )}
      <Button
        variant="secondary"
        onPress={openAllMembers}
        accessibilityLabel={addLabel}
        testID="rooms-add-members"
      >
        {addLabel}
      </Button>
      {!isCompact && room.paused === "manual" ? (
        <StatusBadge label={pausedLabel} variant="warning" size="xs" />
      ) : null}
    </View>
  );
}

function MemberChip({
  member,
  agent,
  onOpenMembers,
}: {
  member: RoomSummary["members"][number];
  agent?: RoomDirectoryAgent;
  onOpenMembers: (agentId?: string) => void;
}) {
  const { t } = useTranslation();
  const label = member.title || memberDisplayHandle(member);
  const statusLabel = memberStatusLabel(agent, t);
  const statusDotStyle = memberStatusDotStyle(agent);
  const openMembers = useCallback(
    () => onOpenMembers(member.agentId),
    [member.agentId, onOpenMembers],
  );
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={`${t("rooms.openMembersFor", { name: label })}, ${statusLabel}`}
      onPress={openMembers}
      highlightStyle={styles.memberChipHighlight}
      style={styles.memberChip}
      testID={`rooms-member-chip-${member.agentId}`}
    >
      <RoomAvatar label={label} seed={member.agentId} size={18} />
      <Text style={styles.memberChipText}>@{memberDisplayHandle(member)}</Text>
      <View accessibilityLabel={statusLabel} style={[styles.statusDot, statusDotStyle]} />
    </PressHighlight>
  );
}

function memberStatusLabel(
  agent: RoomDirectoryAgent | undefined,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (!agent) return t("rooms.statusUnknown");
  if (agent.running) return t("rooms.running");
  return t("rooms.idle");
}

function memberStatusDotStyle(agent: RoomDirectoryAgent | undefined) {
  if (!agent) return styles.statusDotUnknown;
  if (agent.running) return styles.statusDotRunning;
  return styles.statusDotIdle;
}

function EmptyState({
  title,
  body,
  testID,
  children,
}: {
  title: string;
  body: string;
  testID: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.center} testID={testID}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.muted}>{body}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    backgroundColor: theme.colors.surface0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  searchWrap: {
    width: 260,
    minWidth: 180,
    maxWidth: 320,
  },
  hostLine: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  hostLabel: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hostDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  hostDotOnline: {
    backgroundColor: theme.colors.accent,
  },
  hostDotOffline: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  compactSearch: {
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  alertWrap: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  body: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  listPane: {
    width: 320,
    minHeight: 0,
    alignSelf: "stretch",
    borderEndWidth: 1,
    borderEndColor: theme.colors.border,
  },
  listPaneCompact: {
    width: "100%",
    flex: 1,
    borderEndWidth: 0,
  },
  listScroll: {
    flex: 1,
  },
  listScrollContent: {
    flexGrow: 1,
  },
  listHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  listHeadLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  loadMoreWrap: {
    alignItems: "center",
    paddingVertical: theme.spacing[2],
  },
  detailPane: {
    flex: 1,
    minWidth: 0,
  },
  detailHead: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  detailTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  detailTitle: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  memberStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  memberChip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  memberChipHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  memberChipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  memberAvatarStack: {
    flexDirection: "row",
    alignItems: "center",
  },
  memberAvatarFrame: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: theme.colors.surface0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface0,
  },
  memberAvatarOverlap: {
    marginStart: -6,
  },
  memberCount: {
    marginStart: theme.spacing[1.5],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
  pauseBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
  },
  pauseText: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  transcriptWrap: {
    flex: 1,
    minHeight: 0,
  },
  detailAlert: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
  },
  refreshing: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
    gap: theme.spacing[2],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
