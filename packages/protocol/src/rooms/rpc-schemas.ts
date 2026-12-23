import { z } from "zod";
import {
  RoomActivitySchema,
  RoomDetailSchema,
  RoomMemberSchema,
  RoomMessageSchema,
  RoomSummarySchema,
} from "./types.js";

const requestId = z.string();
const roomId = z.string().min(1);
const messageText = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, {
    message: "Room message cannot be empty",
  });
const responseErrorFields = {
  error: z.string().nullable(),
  errorCode: z.string().nullable().optional(),
} as const;

export const RoomListRequestSchema = z.object({
  type: z.literal("room.list.request"),
  requestId,
  limit: z.number().int().positive().optional(),
  cursor: z.string().min(1).optional(),
});

export const RoomListResponseSchema = z.object({
  type: z.literal("room.list.response"),
  payload: z.object({
    requestId,
    rooms: z.array(RoomSummarySchema),
    nextCursor: z.string().nullable().optional(),
    ...responseErrorFields,
  }),
});

export const RoomCreateRequestSchema = z.object({
  type: z.literal("room.create.request"),
  requestId,
  name: z.string().trim().min(1),
  purpose: z.string().trim().nullable().optional(),
  description: z.string().trim().nullable().optional(),
  memberAgentIds: z.array(z.string().min(1)).optional(),
  // COMPAT(roomsDispatch): optional launch settings for the auto-created dispatcher.
  dispatch: z
    .object({
      profileId: z.string().min(1).optional(),
      workspaceId: z.string().min(1).optional(),
      cwd: z.string().min(1).optional(),
      title: z.string().min(1).optional(),
    })
    .optional(),
});

export const RoomCreateResponseSchema = z.object({
  type: z.literal("room.create.response"),
  payload: z.object({
    requestId,
    room: RoomDetailSchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomInspectRequestSchema = z.object({
  type: z.literal("room.inspect.request"),
  requestId,
  roomId,
  beforeSeq: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
});

export const RoomInspectResponseSchema = z.object({
  type: z.literal("room.inspect.response"),
  payload: z.object({
    requestId,
    room: RoomDetailSchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomUpdateRequestSchema = z.object({
  type: z.literal("room.update.request"),
  requestId,
  roomId,
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().nullable().optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
});

export const RoomUpdateResponseSchema = z.object({
  type: z.literal("room.update.response"),
  payload: z.object({
    requestId,
    room: RoomSummarySchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomPostRequestSchema = z.object({
  type: z.literal("room.post.request"),
  requestId,
  roomId,
  text: messageText,
  clientMessageId: z.string().min(1).optional(),
});

export const RoomPostResponseSchema = z.object({
  type: z.literal("room.post.response"),
  payload: z.object({
    requestId,
    message: RoomMessageSchema.nullable(),
    room: RoomSummarySchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomAddMemberRequestSchema = z.object({
  type: z.literal("room.add_member.request"),
  requestId,
  roomId,
  agentId: z.string().min(1),
});

export const RoomAddMemberResponseSchema = z.object({
  type: z.literal("room.add_member.response"),
  payload: z.object({
    requestId,
    room: RoomSummarySchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomRemoveMemberRequestSchema = z.object({
  type: z.literal("room.remove_member.request"),
  requestId,
  roomId,
  agentId: z.string().min(1),
});

export const RoomRemoveMemberResponseSchema = z.object({
  type: z.literal("room.remove_member.response"),
  payload: z.object({
    requestId,
    room: RoomSummarySchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomSetPausedRequestSchema = z.object({
  type: z.literal("room.set_paused.request"),
  requestId,
  roomId,
  paused: z.boolean(),
});

export const RoomSetPausedResponseSchema = z.object({
  type: z.literal("room.set_paused.response"),
  payload: z.object({
    requestId,
    room: RoomSummarySchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomMarkSeenRequestSchema = z.object({
  type: z.literal("room.mark_seen.request"),
  requestId,
  roomId,
  seq: z.number().int().positive().optional(),
});

export const RoomMarkSeenResponseSchema = z.object({
  type: z.literal("room.mark_seen.response"),
  payload: z.object({
    requestId,
    room: RoomSummarySchema.nullable(),
    ...responseErrorFields,
  }),
});

export const RoomDeleteRequestSchema = z.object({
  type: z.literal("room.delete.request"),
  requestId,
  roomId,
});

export const RoomDeleteResponseSchema = z.object({
  type: z.literal("room.delete.response"),
  payload: z.object({
    requestId,
    roomId,
    ...responseErrorFields,
  }),
});

export const RoomUpdatedMessageSchema = z.object({
  type: z.literal("room.updated"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    room: RoomSummarySchema,
  }),
});

export const RoomMessageMessageSchema = z.object({
  type: z.literal("room.message"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    roomId,
    message: RoomMessageSchema,
    room: RoomSummarySchema,
  }),
});

export const RoomMembersUpdatedMessageSchema = z.object({
  type: z.literal("room.members_updated"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    roomId,
    members: z.array(RoomMemberSchema),
    room: RoomSummarySchema,
    addedAgentIds: z.array(z.string().min(1)).optional(),
    removedAgentIds: z.array(z.string().min(1)).optional(),
  }),
});

export const RoomActivityMessageSchema = z.object({
  type: z.literal("room.activity"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    roomId,
    room: RoomSummarySchema,
    activity: RoomActivitySchema,
  }),
});

export const RoomMentionMessageSchema = z.object({
  type: z.literal("room.mention"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    roomId,
    room: RoomSummarySchema,
    message: RoomMessageSchema,
  }),
});

export const RoomDeletedMessageSchema = z.object({
  type: z.literal("room.deleted"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    roomId,
    // COMPAT(roomsScopedEvents): lets scoped sessions filter a deletion after members are gone.
    memberAgentIds: z.array(z.string().min(1)).optional(),
  }),
});

export const RoomOutboundMessageSchemas = [
  RoomListResponseSchema,
  RoomCreateResponseSchema,
  RoomInspectResponseSchema,
  RoomUpdateResponseSchema,
  RoomPostResponseSchema,
  RoomAddMemberResponseSchema,
  RoomRemoveMemberResponseSchema,
  RoomSetPausedResponseSchema,
  RoomMarkSeenResponseSchema,
  RoomDeleteResponseSchema,
  RoomUpdatedMessageSchema,
  RoomMessageMessageSchema,
  RoomMembersUpdatedMessageSchema,
  RoomActivityMessageSchema,
  RoomMentionMessageSchema,
  RoomDeletedMessageSchema,
] as const;

export const RoomInboundRequestSchemas = [
  RoomListRequestSchema,
  RoomCreateRequestSchema,
  RoomInspectRequestSchema,
  RoomUpdateRequestSchema,
  RoomPostRequestSchema,
  RoomAddMemberRequestSchema,
  RoomRemoveMemberRequestSchema,
  RoomSetPausedRequestSchema,
  RoomMarkSeenRequestSchema,
  RoomDeleteRequestSchema,
] as const;
