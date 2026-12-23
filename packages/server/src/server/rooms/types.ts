import type {
  RoomActivity,
  RoomMember,
  RoomMessage,
  RoomMessageAuthor,
  RoomPauseState,
  RoomSummary,
  RoomSystemEvent,
} from "@getpaseo/protocol/rooms/types";
import type {
  AgentPromptSource,
  PromptCallerIdentity,
  QueuedMessageSender,
} from "../agent/agent-messages/index.js";
import type { SessionOutboundMessage } from "../messages.js";

export interface RoomRecord {
  id: string;
  name: string;
  purpose: string | null;
  description: string | null;
  descriptionUpdatedAt: string | null;
  descriptionUpdatedBy: string | null;
  paused: RoomPauseState;
  nextSeq: number;
  humanSeenSeq: number;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface RoomMemberRecord {
  roomId: string;
  agentId: string;
  handle: string;
  title: string;
  role: string;
  joinedAt: string;
  readCursor: number;
}

export interface RoomMessageRecord {
  id: string;
  roomId: string;
  seq: number;
  author: RoomMessageAuthor;
  text: string;
  createdAt: string;
  humanMentioned: boolean;
  systemEvent?: RoomSystemEvent;
  replyToSeq?: number;
  deliveryId?: string;
}

export interface RoomDeliveryProvenance {
  source: AgentPromptSource | null;
  author?: QueuedMessageSender;
}

export type RoomDeliveryStatus = "pending" | "delivered" | "failed";

export interface RoomDeliveryRecord {
  roomId: string;
  agentId: string;
  deliveryId: string;
  fromSeq: number;
  throughSeq: number;
  status: RoomDeliveryStatus;
  provenance: RoomDeliveryProvenance;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  attempt: number;
  nextRetryAt: string | null;
}

export type RoomPoster =
  | { kind: "human"; identity?: PromptCallerIdentity }
  | { kind: "agent"; agentId: string };

export type RoomEvent =
  | Extract<SessionOutboundMessage, { type: "room.updated" }>
  | Extract<SessionOutboundMessage, { type: "room.message" }>
  | Extract<SessionOutboundMessage, { type: "room.members_updated" }>
  | Extract<SessionOutboundMessage, { type: "room.activity" }>
  | Extract<SessionOutboundMessage, { type: "room.mention" }>
  | Extract<SessionOutboundMessage, { type: "room.deleted" }>;

export interface RoomUnreadBatch {
  room: RoomRecord;
  member: RoomMemberRecord;
  messages: RoomMessage[];
  hasMore: boolean;
}

export interface RoomPostResult {
  created: boolean;
  message: RoomMessage;
  room: RoomSummary;
}

export type RoomActivityRecord = RoomActivity;

export interface RoomDispatchJobRecord {
  roomId: string;
  addedAgentIds: string[];
  targetRevision: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoomMemberChangeResult {
  changed: boolean;
  room: RoomSummary;
  members: RoomMember[];
  message: RoomMessage | null;
  pendingDeliveries: Array<{ agentId: string; deliveryId: string }>;
  addedAgentIds?: string[];
  removedAgentIds?: string[];
}

export interface RoomPauseChangeResult {
  changed: boolean;
  room: RoomSummary;
  message: RoomMessage | null;
  wasPaused: boolean;
}

export interface RoomDeleteResult {
  roomId: string;
  pendingDeliveries: Array<{ agentId: string; deliveryId: string }>;
  memberAgentIds: string[];
}

export interface AgentRoomRemovalResult {
  roomId: string;
  room: RoomSummary;
  members: RoomMember[];
  message: RoomMessage;
  pendingDeliveries: string[];
}

export interface RoomDeliveryCompletion {
  delivered: boolean;
  memberPresent: boolean;
  roomPaused: boolean;
  hasMoreWakes: boolean;
  advancedTo: number | null;
}
