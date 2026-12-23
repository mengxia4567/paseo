import type { TFunction } from "i18next";

export interface RoomErrorInfo {
  code: string | null;
  message: string;
}

const ERROR_TRANSLATION_KEYS: Record<string, string> = {
  room_not_found: "rooms.errors.roomNotFound",
  not_found: "rooms.errors.roomNotFound",
  room_name_conflict: "rooms.errors.roomNameConflict",
  conflict: "rooms.errors.roomNameConflict",
  room_revision_conflict: "rooms.errors.revisionConflict",
  agent_not_found: "rooms.errors.agentNotFound",
  agent_archived: "rooms.errors.agentArchived",
  agent_internal: "rooms.errors.agentInternal",
  agent_background: "rooms.errors.agentBackground",
  agent_delegated: "rooms.errors.agentDelegated",
  agent_child: "rooms.errors.agentDelegated",
  agent_not_eligible: "rooms.errors.agentNotEligible",
  agent_unavailable: "rooms.errors.agentNotEligible",
  member_not_found: "rooms.errors.memberNotFound",
  not_member: "rooms.errors.notMember",
  invalid_input: "rooms.errors.invalidInput",
  invalid_request: "rooms.errors.invalidInput",
  room_access_denied: "rooms.errors.accessDenied",
  room_forbidden: "rooms.errors.accessDenied",
  permission_denied: "rooms.errors.accessDenied",
  forbidden: "rooms.errors.accessDenied",
  unauthorized: "rooms.errors.accessDenied",
  scope_denied: "rooms.errors.accessDenied",
  room_not_in_scope: "rooms.errors.accessDenied",
  access_denied: "rooms.errors.accessDenied",
  unsupported_capability: "rooms.errors.hostUpdateRequired",
  rate_limited: "rooms.errors.rateLimited",
};

const REMOVED_ROOM_CODES = new Set([
  "room_not_found",
  "not_found",
  "room_access_denied",
  "room_forbidden",
  "permission_denied",
  "forbidden",
  "unauthorized",
  "scope_denied",
  "room_not_in_scope",
  "access_denied",
]);

export function readRoomError(error: unknown): RoomErrorInfo {
  if (error && typeof error === "object") {
    const record = error as { errorCode?: unknown; code?: unknown; message?: unknown };
    const errorCode = typeof record.errorCode === "string" ? record.errorCode : null;
    const fallbackCode =
      !errorCode && record.code === "unsupported_capability" ? "unsupported_capability" : null;
    let message = "";
    if (error instanceof Error) {
      message = error.message;
    } else if (typeof record.message === "string") {
      message = record.message;
    }
    return {
      code: errorCode ?? fallbackCode,
      message,
    };
  }
  return { code: null, message: typeof error === "string" ? error : "" };
}

export function isRemovedRoomError(error: unknown): boolean {
  const { code } = readRoomError(error);
  return code !== null && REMOVED_ROOM_CODES.has(code);
}

export function localizeRoomError(error: unknown, t: TFunction): string {
  const info = readRoomError(error);
  if (info.code) {
    const key = ERROR_TRANSLATION_KEYS[info.code];
    return key ? t(key) : t("rooms.errors.generic");
  }
  return info.message.trim() || t("rooms.errors.generic");
}
