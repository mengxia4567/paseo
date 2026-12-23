import type { TFunction } from "i18next";
import type { RoomMessage, RoomSystemEvent } from "@getpaseo/protocol/rooms/types";
import { localCalendarDaysBetween } from "@/utils/time";

function paramString(params: RoomSystemEvent["params"], keys: readonly string[]): string | null {
  if (!params) return null;
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
  }
  return null;
}

function formatHandles(value: string): string {
  return value
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((handle) => (handle.startsWith("@") ? handle : `@${handle}`))
    .join(", ");
}

export function formatRoomSystemMessage(message: RoomMessage, t: TFunction): string {
  const event = message.systemEvent;
  if (!event) return message.text;

  switch (event.code) {
    case "room_created": {
      const raw = paramString(event.params, ["handles", "memberHandles", "members", "handle"]);
      if (!raw) return t("rooms.systemEvents.roomCreated");
      return t("rooms.systemEvents.roomCreatedWith", {
        handles: formatHandles(raw),
      });
    }
    case "member_joined": {
      const handle = paramString(event.params, ["handle", "memberHandle", "agentHandle", "member"]);
      return handle
        ? t("rooms.systemEvents.memberJoined", { handle })
        : t("rooms.systemEvents.generic");
    }
    case "member_left": {
      const handle = paramString(event.params, ["handle", "memberHandle", "agentHandle", "member"]);
      return handle
        ? t("rooms.systemEvents.memberLeft", { handle })
        : t("rooms.systemEvents.generic");
    }
    case "room_paused":
      return t("rooms.systemEvents.roomPaused");
    case "room_resumed":
      return t("rooms.systemEvents.roomResumed");
    default:
      return t("rooms.systemEvents.generic");
  }
}

export function roomMessageDateKey(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function formatRoomDateDivider(
  value: string,
  t: TFunction,
  now: Date = new Date(),
): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const daysAgo = localCalendarDaysBetween(date, now);
  const shortDate = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  if (daysAgo === 0) return `${t("rooms.today")} · ${shortDate}`;
  if (daysAgo === 1) return `${t("rooms.yesterday")} · ${shortDate}`;
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
  });
}
