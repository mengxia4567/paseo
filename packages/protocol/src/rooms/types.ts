import { z } from "zod";

export const RoomPauseStateSchema = z.enum(["none", "manual"]);
export type RoomPauseState = z.infer<typeof RoomPauseStateSchema>;

export const RoomMemberSchema = z.object({
  agentId: z.string().min(1),
  handle: z.string().min(1),
  title: z.string(),
  joinedAt: z.string(),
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

export const RoomMessageSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  seq: z.number().int().positive(),
  author: RoomMessageAuthorSchema,
  text: z.string(),
  createdAt: z.string(),
});
export type RoomMessage = z.infer<typeof RoomMessageSchema>;

export const RoomSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  purpose: z.string().nullable(),
  paused: RoomPauseStateSchema,
  members: z.array(RoomMemberSchema),
  unreadMentionCount: z.number().int().nonnegative(),
  lastMessage: RoomMessageSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RoomSummary = z.infer<typeof RoomSummarySchema>;

export const RoomDetailSchema = RoomSummarySchema.extend({
  messages: z.array(RoomMessageSchema),
  hasEarlierMessages: z.boolean(),
});
export type RoomDetail = z.infer<typeof RoomDetailSchema>;
