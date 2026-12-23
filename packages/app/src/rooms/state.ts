import type {
  RoomActivity,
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
  activities: RoomActivity[];
}

export interface HostRoomsState {
  status: RoomsHostStatus;
  error: string | null;
  rooms: RoomSummary[];
  details: Record<string, RoomDetailState>;
  nextCursor: string | null;
  loadingMore: boolean;
}

export const EMPTY_HOST_ROOMS: HostRoomsState = {
  status: "idle",
  error: null,
  rooms: [],
  details: {},
  nextCursor: null,
  loadingMore: false,
};

/** The canonical room notes, with the legacy purpose field as the old-host fallback. */
export function roomDescription(room: Pick<RoomSummary, "description" | "purpose">): string | null {
  const description = room.description?.trim();
  if (description) return description;
  const purpose = room.purpose?.trim();
  return purpose || null;
}

export function roomActivityKey(
  activity: Pick<RoomActivity, "roomId" | "agentId" | "deliveryId" | "turnId">,
): string {
  const correlation = activity.deliveryId ?? activity.turnId ?? "";
  return `${activity.roomId}\u0000${activity.agentId}\u0000${correlation}`;
}

export function mergeRoomActivity(
  activities: readonly RoomActivity[],
  incoming: RoomActivity,
): RoomActivity[] {
  const key = roomActivityKey(incoming);
  const removes = incoming.phase === "done";
  let replaced = false;
  const next: RoomActivity[] = [];
  for (const activity of activities) {
    if (roomActivityKey(activity) === key) {
      if (!removes) {
        next.push(incoming);
        replaced = true;
      }
      continue;
    }
    if (removes && incoming.messageId && activity.messageId === incoming.messageId) continue;
    next.push(activity);
  }
  if (!removes && !replaced) next.push(incoming);
  return next;
}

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
  const existing = rooms.find((entry) => entry.id === room.id);
  if (existing && isStaleRoomRevision(existing.revision, room.revision)) return [...rooms];
  const next = rooms.filter((entry) => entry.id !== room.id);
  next.push(room);
  next.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return next;
}

export function isStaleRoomRevision(
  current: number | undefined,
  incoming: number | undefined,
): boolean {
  if (incoming === undefined) return current !== undefined;
  if (current === undefined) return false;
  return incoming < current;
}

export function applyRoomList(state: HostRoomsState, rooms: RoomSummary[]): HostRoomsState {
  const currentRooms = new Map(state.rooms.map((room) => [room.id, room]));
  const mergedRooms = rooms.map((room) => {
    const current = currentRooms.get(room.id);
    return current && isStaleRoomRevision(current.revision, room.revision) ? current : room;
  });
  const details: Record<string, RoomDetailState> = { ...state.details };
  for (const room of mergedRooms) {
    const detail = state.details[room.id];
    if (!detail || !detail.room || isStaleRoomRevision(detail.room.revision, room.revision))
      continue;
    details[room.id] = {
      ...detail,
      room: {
        ...detail.room,
        ...room,
        messages: detail.room.messages,
        hasEarlierMessages: detail.room.hasEarlierMessages,
      },
    };
  }
  return { ...state, status: "ready", error: null, rooms: mergedRooms, details };
}

export function appendRoomList(state: HostRoomsState, rooms: RoomSummary[]): HostRoomsState {
  let nextRooms = [...state.rooms];
  for (const room of rooms) {
    nextRooms = upsertRoomSummary(nextRooms, room);
  }
  return { ...state, rooms: nextRooms };
}

export function applyRoomDetail(
  state: HostRoomsState,
  room: RoomDetail,
  options?: { earlier?: boolean },
): HostRoomsState {
  const previous = state.details[room.id]?.room;
  const existingSummary = previous ?? state.rooms.find((entry) => entry.id === room.id);
  const stale = Boolean(
    existingSummary && isStaleRoomRevision(existingSummary.revision, room.revision),
  );
  const messages =
    options?.earlier && previous
      ? mergeRoomMessages(previous.messages, room.messages)
      : mergeRoomMessages(previous?.messages ?? [], room.messages);
  const earlierCount = room.earlierCount ?? previous?.earlierCount;
  const activities = resolveRoomActivities(state.details[room.id], room, stale);
  const detail: RoomDetail = {
    ...room,
    ...(stale && existingSummary
      ? {
          name: existingSummary.name,
          purpose: existingSummary.purpose,
          description: existingSummary.description,
          descriptionUpdatedAt: existingSummary.descriptionUpdatedAt,
          descriptionUpdatedBy: existingSummary.descriptionUpdatedBy,
          paused: existingSummary.paused,
          members: existingSummary.members,
          unreadMentionCount: existingSummary.unreadMentionCount,
          lastMessage: existingSummary.lastMessage,
          createdAt: existingSummary.createdAt,
          updatedAt: existingSummary.updatedAt,
          revision: existingSummary.revision,
        }
      : {}),
    messages,
    hasEarlierMessages: room.hasEarlierMessages,
    ...(earlierCount !== undefined ? { earlierCount } : {}),
  };
  return {
    ...state,
    rooms: upsertRoomSummary(state.rooms, stale && existingSummary ? existingSummary : room),
    details: {
      ...state.details,
      [room.id]: {
        status: "ready",
        error: null,
        room: detail,
        loadingEarlier: false,
        activities,
      },
    },
  };
}

function resolveRoomActivities(
  existing: RoomDetailState | undefined,
  room: RoomDetail,
  stale: boolean,
): RoomActivity[] {
  if (stale) return existing?.activities ?? room.activities ?? [];
  return room.activities ?? [];
}

export function applyRoomSummary(state: HostRoomsState, room: RoomSummary): HostRoomsState {
  const listed = state.rooms.find((entry) => entry.id === room.id);
  const detailRoom = state.details[room.id]?.room;
  const currentRevision = detailRoom?.revision ?? listed?.revision;
  if (isStaleRoomRevision(currentRevision, room.revision)) return state;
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
  const activities = detail.activities.filter((activity) => {
    if (input.message.deliveryId && activity.deliveryId === input.message.deliveryId) return false;
    if (activity.messageId && activity.messageId === input.message.id) return false;
    return true;
  });
  return {
    ...withSummary,
    details: {
      ...withSummary.details,
      [input.roomId]: {
        ...detail,
        activities,
        room: {
          ...detail.room,
          messages: mergeRoomMessages(detail.room.messages, [input.message]),
        },
      },
    },
  };
}

export function applyRoomActivity(
  state: HostRoomsState,
  input: { roomId: string; room: RoomSummary; activity: RoomActivity },
): HostRoomsState {
  const withSummary = applyRoomSummary(state, input.room);
  const detail = withSummary.details[input.roomId];
  if (!detail) return withSummary;
  return {
    ...withSummary,
    details: {
      ...withSummary.details,
      [input.roomId]: {
        ...detail,
        activities: mergeRoomActivity(detail.activities, input.activity),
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
