import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useLocalSearchParams } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import Trash2 from "lucide-react-native/icons/trash";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import type { Theme } from "@/styles/theme";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RoomSummary } from "@getpaseo/protocol/rooms/types";
import { MenuHeader } from "@/components/headers/menu-header";
import { CompactHeader } from "@/components/headers/compact-header";
import { HostFilter } from "@/components/hosts/host-filter";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { StatusBadge } from "@/components/ui/status-badge";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { buildRoomDirectory, type RoomDirectoryAgent } from "@/rooms/directory";
import { MembersSheet } from "@/rooms/members-sheet";
import { NewRoomSheet } from "@/rooms/new-room-sheet";
import { RoomAvatar } from "@/rooms/room-avatar";
import { RoomComposer } from "@/rooms/room-composer";
import { RoomList } from "@/rooms/room-list";
import { RoomTranscript } from "@/rooms/room-transcript";
import { loadEarlierRoomMessages, openRoomDetail, refreshHostRooms } from "@/rooms/sync";
import { storeRoomDeleted, storeRoomSummary, useHostRoomsState } from "@/rooms/store";
import { setViewingRoom } from "@/rooms/viewing";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

const ThemedPause = withUnistyles(Pause);
const ThemedPlay = withUnistyles(Play);
const ThemedTrash = withUnistyles(Trash2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const NO_SHORTCUT: ShortcutKey[] = [];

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
  const [selectedHostId, setSelectedHostId] = useState<string | null>(
    typeof params.serverId === "string" ? params.serverId : null,
  );
  const hostId = selectedHostId ?? hosts[0]?.serverId ?? null;
  const host = hosts.find((entry) => entry.serverId === hostId) ?? null;
  const supportsRooms = useHostFeature(hostId, "rooms");
  const connected = useHostRuntimeIsConnected(hostId ?? "");
  const client = useHostRuntimeClient(hostId ?? "");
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
  const [query, setQuery] = useState("");
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(
    typeof params.roomId === "string" ? params.roomId : null,
  );
  const [compactDetail, setCompactDetail] = useState(Boolean(params.roomId));
  const [membersOpen, setMembersOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(params.new === "1");
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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

  useEffect(() => {
    if (!hostId && hosts[0]) setSelectedHostId(hosts[0].serverId);
  }, [hostId, hosts]);

  useEffect(() => {
    if (typeof params.serverId === "string" && params.serverId) {
      setSelectedHostId(params.serverId);
    }
    if (typeof params.roomId === "string" && params.roomId) {
      setSelectedRoomId(params.roomId);
      setCompactDetail(true);
    }
    if (params.new === "1") setNewOpen(true);
  }, [params.new, params.roomId, params.serverId]);

  useEffect(() => {
    if (!isCompact && !selectedRoomId && roomsState.rooms[0]) {
      setSelectedRoomId(roomsState.rooms[0].id);
    }
  }, [isCompact, roomsState.rooms, selectedRoomId]);

  useEffect(() => {
    if (!client || !hostId || !selectedRoomId || !supportsRooms) return;
    void openRoomDetail({ client, serverId: hostId, roomId: selectedRoomId });
  }, [client, hostId, selectedRoomId, supportsRooms]);

  useEffect(() => {
    if (hostId && selectedRoomId && (!isCompact || compactDetail)) {
      setViewingRoom(hostId, selectedRoomId);
    } else {
      setViewingRoom(null, null);
    }
    return () => setViewingRoom(null, null);
  }, [compactDetail, hostId, isCompact, selectedRoomId]);

  const selectRoom = useCallback((roomId: string) => {
    setSelectedRoomId(roomId);
    setCompactDetail(true);
  }, []);

  const selectHost = useCallback((serverId: string) => {
    setSelectedHostId(serverId);
    setSelectedRoomId(null);
    setCompactDetail(false);
  }, []);

  const openNew = useCallback(() => setNewOpen(true), []);
  const closeNew = useCallback(() => setNewOpen(false), []);
  const openMembers = useCallback(() => setMembersOpen(true), []);
  const closeMembers = useCallback(() => setMembersOpen(false), []);
  const closeCompactDetail = useCallback(() => setCompactDetail(false), []);

  const createRoom = useCallback(
    async (input: { name: string; purpose: string; memberAgentIds: string[] }) => {
      if (!client || !hostId) return;
      setCreating(true);
      setActionError(null);
      try {
        const room = await client.createRoom({
          name: input.name,
          purpose: input.purpose || null,
          memberAgentIds: input.memberAgentIds,
        });
        storeRoomSummary(hostId, room);
        setNewOpen(false);
        selectRoom(room.id);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      } finally {
        setCreating(false);
      }
    },
    [client, hostId, selectRoom],
  );

  const togglePause = useCallback(async () => {
    if (!client || !hostId || !selectedRoom) return;
    try {
      const room = await client.setRoomPaused({
        roomId: selectedRoom.id,
        paused: selectedRoom.paused !== "manual",
      });
      storeRoomSummary(hostId, room);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, [client, hostId, selectedRoom]);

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
    try {
      await client.deleteRoom(selectedRoom.id);
      storeRoomDeleted(hostId, selectedRoom.id);
      setSelectedRoomId(null);
      setCompactDetail(false);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, [client, hostId, selectedRoom, t]);

  const retryLoad = useCallback(() => {
    if (client && hostId) void refreshHostRooms({ client, serverId: hostId });
  }, [client, hostId]);

  const handlePausePress = useCallback(() => {
    void togglePause();
  }, [togglePause]);

  const handleDeletePress = useCallback(() => {
    void deleteRoom();
  }, [deleteRoom]);

  const handleSend = useCallback(
    async (text: string) => {
      if (!client || !hostId || !detail) return;
      setActionError(null);
      try {
        const posted = await client.postRoomMessage({ roomId: detail.id, text });
        storeRoomSummary(hostId, posted.room);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
        throw error;
      }
    },
    [client, detail, hostId],
  );

  const handleLoadEarlier = useCallback(() => {
    if (!client || !hostId || !detail) return;
    void loadEarlierRoomMessages({ client, serverId: hostId, roomId: detail.id }).catch((error) => {
      setActionError(error instanceof Error ? error.message : String(error));
    });
  }, [client, detail, hostId]);

  const handleAddMember = useCallback(
    (agentId: string) => {
      if (!client || !hostId || !selectedRoom) return;
      setActionError(null);
      void client
        .addRoomMember({ roomId: selectedRoom.id, agentId })
        .then((room) => {
          storeRoomSummary(hostId, room);
          return room;
        })
        .catch((error) => {
          setActionError(error instanceof Error ? error.message : String(error));
        });
    },
    [client, hostId, selectedRoom],
  );

  const handleRemoveMember = useCallback(
    (agentId: string) => {
      if (!client || !hostId || !selectedRoom) return;
      setActionError(null);
      void client
        .removeRoomMember({ roomId: selectedRoom.id, agentId })
        .then((room) => {
          storeRoomSummary(hostId, room);
          return room;
        })
        .catch((error) => {
          setActionError(error instanceof Error ? error.message : String(error));
        });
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
    client,
    roomsState,
    directory,
    query,
    setQuery,
    selectedRoomId,
    compactDetail,
    membersOpen,
    newOpen,
    creating,
    actionError,
    filteredRooms,
    selectedRoom,
    detailState,
    detail,
    hostLabel,
    hostFilterHosts,
    selectRoom,
    selectHost,
    openNew,
    closeNew,
    openMembers,
    closeMembers,
    closeCompactDetail,
    createRoom,
    retryLoad,
    handlePausePress,
    handleDeletePress,
    handleSend,
    handleLoadEarlier,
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
    client,
    roomsState,
    directory,
    query,
    setQuery,
    selectedRoomId,
    compactDetail,
    membersOpen,
    newOpen,
    creating,
    actionError,
    filteredRooms,
    selectedRoom,
    detailState,
    detail,
    hostLabel,
    hostFilterHosts,
    selectRoom,
    selectHost,
    openNew,
    closeNew,
    openMembers,
    closeMembers,
    closeCompactDetail,
    createRoom,
    retryLoad,
    handlePausePress,
    handleDeletePress,
    handleSend,
    handleLoadEarlier,
    handleAddMember,
    handleRemoveMember,
  } = model;
  const supportsRooms = useHostFeature(hostId, "rooms");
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
    />
  );
  const compactActions = (
    <RoomsCompactActions
      paused={selectedRoom?.paused === "manual"}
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
          showHostFilter={hosts.length > 1 && isCompact}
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

      {actionError ? <Text style={styles.error}>{actionError}</Text> : null}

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
        selectedRoomId={selectedRoomId}
        selectedRoom={selectedRoom}
        detail={detail}
        detailStatus={detailState?.status}
        detailError={detailState?.error}
        loadingEarlier={detailState?.loadingEarlier ?? false}
        hostId={hostId}
        client={client}
        directory={directory}
        onRetry={retryLoad}
        onSelectRoom={selectRoom}
        onNewRoom={openNew}
        onPause={handlePausePress}
        onDelete={handleDeletePress}
        onOpenMembers={openMembers}
        onLoadEarlier={handleLoadEarlier}
        onSend={handleSend}
      />

      <RoomsSheets
        selectedRoom={selectedRoom}
        hostId={hostId}
        hostLabel={hostLabel}
        directory={directory}
        membersOpen={membersOpen}
        newOpen={newOpen}
        creating={creating}
        onCloseMembers={closeMembers}
        onAddMember={handleAddMember}
        onRemoveMember={handleRemoveMember}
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
  newOpen,
  creating,
  onCloseMembers,
  onAddMember,
  onRemoveMember,
  onCloseNew,
  onCreate,
}: {
  selectedRoom: RoomSummary | null;
  hostId: string | null;
  hostLabel: string;
  directory: RoomDirectoryAgent[];
  membersOpen: boolean;
  newOpen: boolean;
  creating: boolean;
  onCloseMembers: () => void;
  onAddMember: (agentId: string) => void;
  onRemoveMember: (agentId: string) => void;
  onCloseNew: () => void;
  onCreate: (input: { name: string; purpose: string; memberAgentIds: string[] }) => void;
}) {
  return (
    <>
      {selectedRoom && hostId ? (
        <MembersSheet
          visible={membersOpen}
          serverId={hostId}
          hostLabel={hostLabel}
          roomName={selectedRoom.name}
          members={selectedRoom.members}
          directory={directory}
          onClose={onCloseMembers}
          onAdd={onAddMember}
          onRemove={onRemoveMember}
        />
      ) : null}
      <NewRoomSheet
        visible={newOpen}
        hostLabel={hostLabel}
        directory={directory}
        creating={creating}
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
}: {
  hostsCount: number;
  hostFilterHosts: Array<{ serverId: string; label: string }>;
  hostId: string | null;
  isCompact: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onSelectHost: (serverId: string) => void;
  onNewRoom: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.headerRight}>
      {hostsCount > 1 ? (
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
      <Button variant="default" onPress={onNewRoom} testID="rooms-new">
        {t("rooms.newRoom")}
      </Button>
    </View>
  );
}

function RoomsCompactActions({
  paused,
  onPause,
  onDelete,
}: {
  paused: boolean;
  onPause: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const pauseLabel = paused ? t("rooms.resume") : t("rooms.pause");
  return (
    <View style={styles.headerRight}>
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
  showHostFilter,
  hostFilterHosts,
  hostId,
  onSelectHost,
}: {
  connected: boolean;
  hostLabel: string;
  showHostFilter: boolean;
  hostFilterHosts: Array<{ serverId: string; label: string }>;
  hostId: string | null;
  onSelectHost: (serverId: string) => void;
}) {
  return (
    <View style={styles.hostLine}>
      <View style={[styles.hostDot, connected ? styles.hostDotOnline : styles.hostDotOffline]} />
      <Text style={styles.hostLabel}>{hostLabel}</Text>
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
  selectedRoomId,
  selectedRoom,
  detail,
  detailStatus,
  detailError,
  loadingEarlier,
  hostId,
  client,
  directory,
  onRetry,
  onSelectRoom,
  onNewRoom,
  onPause,
  onDelete,
  onOpenMembers,
  onLoadEarlier,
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
  selectedRoomId: string | null;
  selectedRoom: RoomSummary | null;
  detail: import("@getpaseo/protocol/rooms/types").RoomDetail | null;
  detailStatus?: string;
  detailError?: string | null;
  loadingEarlier: boolean;
  hostId: string | null;
  client: DaemonClient | null;
  directory: RoomDirectoryAgent[];
  onRetry: () => void;
  onSelectRoom: (roomId: string) => void;
  onNewRoom: () => void;
  onPause: () => void;
  onDelete: () => void;
  onOpenMembers: () => void;
  onLoadEarlier: () => void;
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
          selectedRoomId={selectedRoomId}
          onSelect={onSelectRoom}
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
          loadingEarlier={loadingEarlier}
          hostId={hostId}
          client={client}
          directory={directory}
          onNewRoom={onNewRoom}
          onPause={onPause}
          onDelete={onDelete}
          onOpenMembers={onOpenMembers}
          onLoadEarlier={onLoadEarlier}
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
  selectedRoomId,
  onSelect,
}: {
  isCompact: boolean;
  showNoSearch: boolean;
  rooms: RoomSummary[];
  selectedRoomId: string | null;
  onSelect: (roomId: string) => void;
}) {
  const { t } = useTranslation();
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
        <ScrollView style={styles.listScroll} contentContainerStyle={styles.listScrollContent}>
          <RoomList
            rooms={rooms}
            selectedRoomId={selectedRoomId}
            emptyTitle={t("rooms.emptyListTitle")}
            emptyBody={t("rooms.emptyListBody")}
            onSelect={onSelect}
          />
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
  loadingEarlier,
  hostId,
  client,
  directory,
  onNewRoom,
  onPause,
  onDelete,
  onOpenMembers,
  onLoadEarlier,
  onSend,
}: {
  isCompact: boolean;
  showEmpty: boolean;
  selectedRoom: RoomSummary | null;
  detail: import("@getpaseo/protocol/rooms/types").RoomDetail | null;
  detailStatus?: string;
  detailError?: string | null;
  loadingEarlier: boolean;
  hostId: string | null;
  client: DaemonClient | null;
  directory: RoomDirectoryAgent[];
  onNewRoom: () => void;
  onPause: () => void;
  onDelete: () => void;
  onOpenMembers: () => void;
  onLoadEarlier: () => void;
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
        serverId={hostId ?? ""}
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
        loadingEarlier={loadingEarlier}
        onLoadEarlier={onLoadEarlier}
        onOpenMembers={onOpenMembers}
      />
      {detail && client && hostId ? (
        <RoomComposer
          members={detail.members}
          directory={directory}
          paused={detail.paused === "manual"}
          onSend={onSend}
        />
      ) : null}
    </View>
  );
}

function RoomsDetailHeader({
  isCompact,
  room,
  serverId,
  onPause,
  onDelete,
  onOpenMembers,
}: {
  isCompact: boolean;
  room: RoomSummary;
  serverId: string;
  onPause: () => void;
  onDelete: () => void;
  onOpenMembers: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.detailHead}>
      {!isCompact ? (
        <View style={styles.detailTitleRow}>
          <Text style={styles.detailTitle}>{room.name}</Text>
          <View style={styles.headerRight}>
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
      {room.purpose ? <Text style={styles.purpose}>{room.purpose}</Text> : null}
      <MemberStrip
        isCompact={isCompact}
        room={room}
        serverId={serverId}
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
  loadingEarlier,
  onLoadEarlier,
  onOpenMembers,
}: {
  detailStatus?: string;
  detailError?: string | null;
  detail: import("@getpaseo/protocol/rooms/types").RoomDetail | null;
  hostId: string | null;
  directory: RoomDirectoryAgent[];
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  onOpenMembers: () => void;
}) {
  const { t } = useTranslation();
  if (detailStatus === "loading" && !detail) {
    return (
      <View style={styles.center}>
        <LoadingSpinner color={styles.spinner.color} />
      </View>
    );
  }
  if (detailStatus === "error") {
    return (
      <EmptyState
        title={t("rooms.loadFailed")}
        body={detailError ?? ""}
        testID="rooms-detail-error"
      />
    );
  }
  if (detail && hostId) {
    return (
      <RoomTranscript
        serverId={hostId}
        room={detail}
        directory={directory}
        loadingEarlier={loadingEarlier}
        onLoadEarlier={onLoadEarlier}
        onAddMembers={onOpenMembers}
      />
    );
  }
  return null;
}

function roomMatches(room: RoomSummary, needle: string): boolean {
  if (room.name.toLowerCase().includes(needle)) return true;
  if (room.purpose?.toLowerCase().includes(needle)) return true;
  return room.members.some(
    (member) =>
      member.handle.toLowerCase().includes(needle) || member.title.toLowerCase().includes(needle),
  );
}

function MemberStrip({
  isCompact,
  room,
  serverId,
  onOpenMembers,
  addLabel,
  pausedLabel,
}: {
  isCompact: boolean;
  room: RoomSummary;
  serverId: string;
  onOpenMembers: () => void;
  addLabel: string;
  pausedLabel: string;
}) {
  const { t } = useTranslation();
  const visible = room.members.slice(0, 4);
  const extra = room.members.length - visible.length;
  return (
    <View style={styles.memberStrip}>
      {isCompact ? (
        <View style={styles.memberAvatarStack}>
          {visible.map((member, index) => (
            <View
              key={member.agentId}
              style={[styles.memberAvatarFrame, index === 0 ? null : styles.memberAvatarOverlap]}
            >
              <RoomAvatar label={member.title || member.handle} seed={member.agentId} size={18} />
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
              serverId={serverId}
              agentId={member.agentId}
              label={member.title || member.handle}
              handle={member.handle}
            />
          ))}
          {extra > 0 ? (
            <PressHighlight
              accessibilityRole="button"
              onPress={onOpenMembers}
              highlightStyle={styles.memberChipHighlight}
              style={styles.memberChip}
            >
              <Text style={styles.memberChipText}>+{extra}</Text>
            </PressHighlight>
          ) : null}
        </>
      )}
      <Button variant="secondary" onPress={onOpenMembers} testID="rooms-add-members">
        {addLabel}
      </Button>
      {!isCompact && room.paused === "manual" ? (
        <StatusBadge label={pausedLabel} variant="warning" size="xs" />
      ) : null}
    </View>
  );
}

function MemberChip({
  serverId,
  agentId,
  label,
  handle,
}: {
  serverId: string;
  agentId: string;
  label: string;
  handle: string;
}) {
  const openAgent = useCallback(() => {
    navigateToAgent({ serverId, agentId });
  }, [agentId, serverId]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={openAgent}
      highlightStyle={styles.memberChipHighlight}
      style={styles.memberChip}
    >
      <RoomAvatar label={label} seed={agentId} size={18} />
      <Text style={styles.memberChipText}>@{handle}</Text>
    </PressHighlight>
  );
}

function EmptyState({ title, body, testID }: { title: string; body: string; testID: string }) {
  return (
    <View style={styles.center} testID={testID}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.muted}>{body}</Text>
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
  },
  hostLabel: {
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
  body: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  listPane: {
    width: 320,
    minHeight: 0,
    alignSelf: "stretch",
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
  },
  listPaneCompact: {
    width: "100%",
    flex: 1,
    borderRightWidth: 0,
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
  purpose: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
    marginLeft: -6,
  },
  memberCount: {
    marginLeft: theme.spacing[1.5],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
  error: {
    color: theme.colors.destructive,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
