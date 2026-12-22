import { router, type Href } from "expo-router";
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import MessagesSquare from "lucide-react-native/icons/messages-square";
import { StyleSheet } from "react-native-unistyles";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { DensityIcon } from "@/components/ui/density-icon";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useRouteLocationSelector, type RouteLocation } from "@/navigation/route-location";
import { useHostFeatureMap } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { buildRoomsRoute } from "@/utils/host-routes";
import { pausedRoomCount, unreadMentionTotal } from "./state";
import { useAllHostRoomsStates } from "./store";

const roomsMoreLeading = <DensityIcon icon={MessagesSquare} size="sm" color="foregroundMuted" />;

function selectIsRoomsRoute(location: RouteLocation): boolean {
  return location.isRoomsRoute;
}

export function useRoomsNavVisible(): boolean {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const features = useHostFeatureMap(serverIds, "rooms");
  return serverIds.some((serverId) => features.get(serverId) === true);
}

export function useRoomsNavBadges(): { unread: number; paused: number } {
  const states = useAllHostRoomsStates();
  let unread = 0;
  let paused = 0;
  for (const state of states.values()) {
    unread += unreadMentionTotal(state.rooms);
    paused += pausedRoomCount(state.rooms);
  }
  return { unread, paused };
}

export function RoomsMoreItem({ onSelect }: { onSelect: () => void }) {
  const { t } = useTranslation();
  const visible = useRoomsNavVisible();
  const openRooms = useCallback(() => {
    onSelect();
    router.push(buildRoomsRoute() as Href);
  }, [onSelect]);
  if (!visible) return null;
  return (
    <DropdownMenuItem testID="sidebar-rooms" leading={roomsMoreLeading} onSelect={openRooms}>
      {t("rooms.sidebarLabel")}
    </DropdownMenuItem>
  );
}

function RoomsSidebarBadges({ unread, paused }: { unread: number; paused: number }) {
  const { t } = useTranslation();
  return (
    <View style={styles.badges}>
      {paused > 0 ? <Text style={styles.paused}>{t("rooms.paused")}</Text> : null}
      {unread > 0 ? (
        <View style={styles.unread}>
          <Text style={styles.unreadText}>{unread}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function RoomsSidebarRow({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const { t } = useTranslation();
  const visible = useRoomsNavVisible();
  const badges = useRoomsNavBadges();
  const isActive = useRouteLocationSelector(selectIsRoomsRoute);
  const openRooms = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildRoomsRoute() as Href);
  }, [onBeforeNavigate]);
  const trailing = useMemo(
    () =>
      badges.paused > 0 || badges.unread > 0 ? (
        <RoomsSidebarBadges unread={badges.unread} paused={badges.paused} />
      ) : null,
    [badges.paused, badges.unread],
  );
  if (!visible) return null;
  return (
    <View style={styles.footerRow}>
      <SidebarHeaderRow
        icon={MessagesSquare}
        label={t("rooms.sidebarLabel")}
        onPress={openRooms}
        isActive={isActive}
        testID="sidebar-rooms"
        variant="inline"
        trailing={trailing}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  footerRow: {
    paddingHorizontal: theme.spacing[2],
    paddingTop: theme.spacing[1.5],
  },
  badges: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  paused: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  unread: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  unreadText: {
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.sm,
  },
}));
