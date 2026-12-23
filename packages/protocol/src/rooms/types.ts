import { z } from "zod";

export const RoomPauseStateSchema = z.enum(["none", "manual"]);
export type RoomPauseState = z.infer<typeof RoomPauseStateSchema>;

export const RoomMemberSchema = z.object({
  agentId: z.string().min(1),
  handle: z.string().min(1),
  title: z.string(),
  joinedAt: z.string(),
  // COMPAT(roomMemberRoles): optional; old daemons omit it and old clients ignore it.
  role: z.string().min(1).optional(),
});
export type RoomMember = z.infer<typeof RoomMemberSchema>;

export const RoomMessageAuthorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("human") }),
  z.object({
    kind: z.literal("agent"),
    agentId: z.string().min(1),
    handle: z.string().min(1),
    title: z.string(),
  }),
  z.object({ kind: z.literal("system") }),
]);
export type RoomMessageAuthor = z.infer<typeof RoomMessageAuthorSchema>;

export const ROOM_SYSTEM_EVENT_CODES = [
  "room_created",
  "member_joined",
  "member_left",
  "room_paused",
  "room_resumed",
] as const;

export const RoomSystemEventSchema = z.object({
  // Keep the wire value open so a newer daemon can add event codes without dropping the
  // containing RoomMessage on older clients. Clients localize known codes and keep the legacy
  // English text for unknown ones.
  code: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});
export type RoomSystemEvent = z.infer<typeof RoomSystemEventSchema>;

export const RoomMessageSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  seq: z.number().int().positive(),
  author: RoomMessageAuthorSchema,
  text: z.string(),
  createdAt: z.string(),
  // COMPAT(roomsSystemEvents): older clients render the legacy English text.
  systemEvent: RoomSystemEventSchema.optional(),
  // COMPAT(roomMessageCorrelation): optional grouping metadata for room turns.
  replyToSeq: z.number().int().positive().optional(),
  deliveryId: z.string().min(1).optional(),
});
export type RoomMessage = z.infer<typeof RoomMessageSchema>;

export const RoomSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  purpose: z.string().nullable(),
  // COMPAT(roomDescription): canonical room notes; purpose remains the legacy projection.
  description: z.string().nullable().optional(),
  descriptionUpdatedAt: z.string().optional(),
  descriptionUpdatedBy: z.string().optional(),
  paused: RoomPauseStateSchema,
  members: z.array(RoomMemberSchema),
  unreadMentionCount: z.number().int().nonnegative(),
  lastMessage: RoomMessageSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // COMPAT(roomsRevision): monotonic version for rejecting stale summaries.
  revision: z.number().int().nonnegative().optional(),
});
export type RoomSummary = z.infer<typeof RoomSummarySchema>;

export const RoomActivityPhaseSchema = z.enum(["queued", "thinking", "streaming", "done", "error"]);
export type RoomActivityPhase = z.infer<typeof RoomActivityPhaseSchema>;

export const RoomActivitySchema = z.object({
  roomId: z.string().min(1),
  agentId: z.string().min(1),
  handle: z.string().min(1),
  title: z.string(),
  deliveryId: z.string().min(1).optional(),
  turnId: z.string().min(1).optional(),
  replyToSeq: z.number().int().positive().optional(),
  phase: RoomActivityPhaseSchema,
  text: z.string().optional(),
  error: z.string().optional(),
  messageId: z.string().min(1).optional(),
  updatedAt: z.string(),
});
export type RoomActivity = z.infer<typeof RoomActivitySchema>;

export const RoomDetailSchema = RoomSummarySchema.extend({
  messages: z.array(RoomMessageSchema),
  hasEarlierMessages: z.boolean(),
  // COMPAT(roomsPagination): number of messages before this page, derived from earliest seq.
  earlierCount: z.number().int().nonnegative().optional(),
  // COMPAT(roomsStreaming): active room turns, present only on new daemons.
  activities: z.array(RoomActivitySchema).optional(),
  // COMPAT(roomsAgentRead): these fields are present only on agent room_read responses.
  readMode: z.enum(["unread", "history"]).optional(),
  hasMoreUnread: z.boolean().optional(),
  readCursor: z.number().int().nonnegative().optional(),
});
export type RoomDetail = z.infer<typeof RoomDetailSchema>;
