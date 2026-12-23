import { useSyncExternalStore } from "react";
import {
  applyRoomActivity,
  appendRoomList,
  applyRoomDeleted,
  applyRoomDetail,
  applyRoomList,
  applyRoomMembers,
  applyRoomMessage,
  applyRoomSummary,
  EMPTY_HOST_ROOMS,
  type HostRoomsState,
  type RoomDetailState,
} from "./state";
import { removeRoomFromUi } from "./ui-store";
import type {
  RoomActivity,
  RoomDetail,
  RoomMember,
  RoomMessage,
  RoomSummary,
} from "@getpaseo/protocol/rooms/types";

type Listener = () => void;

const states = new Map<string, HostRoomsState>();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function getHostRoomsState(serverId: string): HostRoomsState {
  return states.get(serverId) ?? EMPTY_HOST_ROOMS;
}

export function subscribeHostRooms(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setHostRoomsState(serverId: string, next: HostRoomsState): void {
  states.set(serverId, next);
  emit();
}

export function patchHostRoomsState(
  serverId: string,
  patch: (state: HostRoomsState) => HostRoomsState,
): void {
  setHostRoomsState(serverId, patch(getHostRoomsState(serverId)));
}

export function setHostRoomsStatus(
  serverId: string,
  status: HostRoomsState["status"],
  error: string | null = null,
): void {
  patchHostRoomsState(serverId, (state) => ({ ...state, status, error }));
}

export function replaceHostRooms(
  serverId: string,
  rooms: RoomSummary[],
  nextCursor: string | null = null,
): void {
  patchHostRoomsState(serverId, (state) => ({
    ...applyRoomList(state, rooms),
    nextCursor,
    loadingMore: false,
  }));
}

export function appendHostRooms(
  serverId: string,
  rooms: RoomSummary[],
  nextCursor: string | null,
): void {
  patchHostRoomsState(serverId, (state) => ({
    ...appendRoomList(state, rooms),
    nextCursor,
    loadingMore: false,
  }));
}

export function setHostRoomsLoadingMore(serverId: string, loadingMore: boolean): void {
  patchHostRoomsState(serverId, (state) =>
    state.loadingMore === loadingMore ? state : { ...state, loadingMore },
  );
}

export function setRoomDetailLoading(serverId: string, roomId: string): void {
  patchHostRoomsState(serverId, (state) => ({
    ...state,
    details: {
      ...state.details,
      [roomId]: {
        status: "loading",
        error: null,
        room: state.details[roomId]?.room ?? null,
        loadingEarlier: state.details[roomId]?.loadingEarlier ?? false,
        activities: state.details[roomId]?.activities ?? [],
      },
    },
  }));
}

export function setRoomDetailError(serverId: string, roomId: string, error: string): void {
  patchHostRoomsState(serverId, (state) => ({
    ...state,
    details: {
      ...state.details,
      [roomId]: {
        status: "error",
        error,
        room: state.details[roomId]?.room ?? null,
        loadingEarlier: false,
        activities: state.details[roomId]?.activities ?? [],
      },
    },
  }));
}

export function setRoomLoadingEarlier(
  serverId: string,
  roomId: string,
  loadingEarlier: boolean,
): void {
  patchHostRoomsState(serverId, (state) => {
    const detail = state.details[roomId];
    if (!detail) return state;
    return {
      ...state,
      details: {
        ...state.details,
        [roomId]: { ...detail, loadingEarlier },
      },
    };
  });
}

export function storeRoomDetail(
  serverId: string,
  room: RoomDetail,
  options?: { earlier?: boolean },
): void {
  patchHostRoomsState(serverId, (state) => applyRoomDetail(state, room, options));
}

export function storeRoomSummary(serverId: string, room: RoomSummary): void {
  patchHostRoomsState(serverId, (state) => applyRoomSummary(state, room));
}

export function storeRoomMessage(
  serverId: string,
  input: { roomId: string; message: RoomMessage; room: RoomSummary },
): void {
  patchHostRoomsState(serverId, (state) => applyRoomMessage(state, input));
}

export function storeRoomActivity(
  serverId: string,
  input: { roomId: string; room: RoomSummary; activity: RoomActivity },
): void {
  patchHostRoomsState(serverId, (state) => applyRoomActivity(state, input));
}

export function storeRoomMembers(
  serverId: string,
  input: { roomId: string; members: RoomMember[]; room: RoomSummary },
): void {
  patchHostRoomsState(serverId, (state) => applyRoomMembers(state, input));
}

export function storeRoomDeleted(serverId: string, roomId: string): void {
  patchHostRoomsState(serverId, (state) => applyRoomDeleted(state, roomId));
  removeRoomFromUi(serverId, roomId);
}

export function clearHostRooms(serverId: string): void {
  states.delete(serverId);
  emit();
}

export function useHostRoomsState(serverId: string | null): HostRoomsState {
  return useSyncExternalStore(
    subscribeHostRooms,
    () => (serverId ? getHostRoomsState(serverId) : EMPTY_HOST_ROOMS),
    () => (serverId ? getHostRoomsState(serverId) : EMPTY_HOST_ROOMS),
  );
}

export function useAllHostRoomsStates(): ReadonlyMap<string, HostRoomsState> {
  return useSyncExternalStore(
    subscribeHostRooms,
    () => states,
    () => states,
  );
}

export function getRoomDetail(serverId: string, roomId: string): RoomDetailState | undefined {
  return getHostRoomsState(serverId).details[roomId];
}
