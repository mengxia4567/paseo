import type {
  RoomDetail,
  RoomMember,
  RoomMessage,
  RoomSummary,
} from "@getpaseo/protocol/rooms/types";

export type RoomsHostStatus = "idle" | "loading" | "ready" | "error" | "unsupported" | "offline";

export interface RoomDetailState {
  status: "loading" | "ready" | "error";
  error: string | null;
  room: RoomDetail | null;
  loadingEarlier: boolean;
}

export interface HostRoomsState {
  status: RoomsHostStatus;
  error: string | null;
  rooms: RoomSummary[];
  details: Record<string, RoomDetailState>;
}

export const EMPTY_HOST_ROOMS: HostRoomsState = {
  status: "idle",
  error: null,
  rooms: [],
  details: {},
};

export function mergeRoomMessages(
  existing: readonly RoomMessage[],
  incoming: readonly RoomMessage[],
): RoomMessage[] {
  const byId = new Map<string, RoomMessage>();
  for (const message of existing) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((left, right) => left.seq - right.seq);
}

export function upsertRoomSummary(rooms: readonly RoomSummary[], room: RoomSummary): RoomSummary[] {
  const next = rooms.filter((entry) => entry.id !== room.id);
  next.push(room);
  next.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return next;
}

export function applyRoomList(state: HostRoomsState, rooms: RoomSummary[]): HostRoomsState {
  const details: Record<string, RoomDetailState> = {};
  for (const room of rooms) {
    const detail = state.details[room.id];
    if (!detail) continue;
    details[room.id] = detail.room
      ? {
          ...detail,
          room: {
            ...detail.room,
            ...room,
            messages: detail.room.messages,
            hasEarlierMessages: detail.room.hasEarlierMessages,
          },
        }
      : detail;
  }
  return { ...state, status: "ready", error: null, rooms, details };
}

export function applyRoomDetail(
  state: HostRoomsState,
  room: RoomDetail,
  options?: { earlier?: boolean },
): HostRoomsState {
  const previous = state.details[room.id]?.room;
  const messages =
    options?.earlier && previous
      ? mergeRoomMessages(previous.messages, room.messages)
      : mergeRoomMessages(previous?.messages ?? [], room.messages);
  const detail: RoomDetail = {
    ...room,
    messages,
    hasEarlierMessages: room.hasEarlierMessages,
  };
  return {
    ...state,
    rooms: upsertRoomSummary(state.rooms, room),
    details: {
      ...state.details,
      [room.id]: {
        status: "ready",
        error: null,
        room: detail,
        loadingEarlier: false,
      },
    },
  };
}

export function applyRoomSummary(state: HostRoomsState, room: RoomSummary): HostRoomsState {
  const detail = state.details[room.id];
  return {
    ...state,
    rooms: upsertRoomSummary(state.rooms, room),
    details: detail?.room
      ? {
          ...state.details,
          [room.id]: {
            ...detail,
            room: {
              ...detail.room,
              ...room,
              messages: detail.room.messages,
              hasEarlierMessages: detail.room.hasEarlierMessages,
            },
          },
        }
      : state.details,
  };
}

export function applyRoomMessage(
  state: HostRoomsState,
  input: { roomId: string; message: RoomMessage; room: RoomSummary },
): HostRoomsState {
  const withSummary = applyRoomSummary(state, input.room);
  const detail = withSummary.details[input.roomId];
  if (!detail?.room) return withSummary;
  return {
    ...withSummary,
    details: {
      ...withSummary.details,
      [input.roomId]: {
        ...detail,
        room: {
          ...detail.room,
          messages: mergeRoomMessages(detail.room.messages, [input.message]),
        },
      },
    },
  };
}

export function applyRoomMembers(
  state: HostRoomsState,
  input: { roomId: string; members: RoomMember[]; room: RoomSummary },
): HostRoomsState {
  return applyRoomSummary(state, { ...input.room, members: input.members });
}

export function applyRoomDeleted(state: HostRoomsState, roomId: string): HostRoomsState {
  const details = { ...state.details };
  delete details[roomId];
  return {
    ...state,
    rooms: state.rooms.filter((room) => room.id !== roomId),
    details,
  };
}

export function unreadMentionTotal(rooms: readonly RoomSummary[]): number {
  return rooms.reduce((total, room) => total + room.unreadMentionCount, 0);
}

export function pausedRoomCount(rooms: readonly RoomSummary[]): number {
  return rooms.filter((room) => room.paused === "manual").length;
}
