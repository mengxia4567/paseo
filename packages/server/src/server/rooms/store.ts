import type { RoomDetail, RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type {
  AgentRoomRemovalResult,
  RoomDeleteResult,
  RoomDeliveryCompletion,
  RoomDeliveryProvenance,
  RoomDeliveryRecord,
  RoomDispatchJobRecord,
  RoomMemberChangeResult,
  RoomMemberRecord,
  RoomPauseChangeResult,
  RoomPostResult,
  RoomRecord,
  RoomUnreadBatch,
} from "./types.js";

export interface CreateRoomStoreInput {
  id: string;
  name: string;
  purpose: string | null;
  description?: string | null;
  descriptionUpdatedAt?: string | null;
  descriptionUpdatedBy?: string | null;
  members: Array<{ agentId: string; title: string; role?: string }>;
  dispatchAnalysisAgentIds?: readonly string[];
  createdAt: string;
  creationMessageId: string;
}

export interface PostRoomMessageStoreInput {
  roomId: string;
  messageId: string;
  text: string;
  author: { kind: "human" } | { kind: "agent"; agentId: string; handle: string; title: string };
  clientMessageId?: string;
  humanMentioned: boolean;
  targetAgentIds: readonly string[];
  replyToSeq?: number;
  deliveryId?: string;
  createdAt: string;
}

export interface AddRoomMemberStoreInput {
  roomId: string;
  agentId: string;
  title: string;
  role?: string;
  enqueueDispatchAnalysis?: boolean;
  messageId: string;
  createdAt: string;
}

export interface RemoveRoomMemberStoreInput {
  roomId: string;
  agentId: string;
  messageId: string;
  createdAt: string;
}

export interface SetRoomPausedStoreInput {
  roomId: string;
  paused: boolean;
  messageId: string;
  createdAt: string;
}

export interface UpdateRoomStoreInput {
  roomId: string;
  name?: string;
  description?: string | null;
  updatedBy?: string | null;
  expectedRevision?: number;
  updatedAt: string;
}

export interface PendingRoomWithdrawal {
  roomId: string;
  agentId: string;
  deliveryId: string;
}

export interface SaveRoomDeliveryInput {
  roomId: string;
  agentId: string;
  deliveryId: string;
  fromSeq: number;
  throughSeq: number;
  provenance: RoomDeliveryProvenance;
  createdAt: string;
}

export interface MarkRoomDeliveryDeliveredInput {
  roomId: string;
  agentId: string;
  deliveryId: string;
  updatedAt: string;
}

export interface MarkRoomDeliveryFailedInput {
  roomId: string;
  agentId: string;
  deliveryId: string;
  error: string;
  updatedAt: string;
  attempt?: number;
  nextRetryAt?: string | null;
}

export interface MarkRoomDeliveryAttemptInput {
  roomId: string;
  agentId: string;
  deliveryId: string;
  updatedAt: string;
}

export interface ListRoomsStoreInput {
  limit?: number;
  cursor?: string;
}

export interface RoomListPage {
  rooms: RoomSummary[];
  nextCursor: string | null;
}

export interface RoomMessagesAfter {
  messages: RoomMessage[];
  hasMore: boolean;
}

export interface CleanupRoomMetadataInput {
  deliveredBefore: string;
  idempotencyBefore: string;
}

export interface CleanupRoomMetadataResult {
  deliveredDeliveries: number;
  idempotencyRecords: number;
}

export interface RemoveAgentFromRoomsStoreInput {
  agentId: string;
  createdAt: string;
  createMessageId: () => string;
}

export interface RoomStore {
  createRoom(input: CreateRoomStoreInput): { detail: RoomDetail; message: RoomMessage };
  listRooms(): RoomSummary[];
  listRoomsPage(input: ListRoomsStoreInput): RoomListPage;
  inspectRoom(input: { roomId: string; beforeSeq?: number; limit?: number }): RoomDetail | null;
  readMessagesAfter(input: {
    roomId: string;
    afterSeq: number;
    limit?: number;
  }): RoomMessagesAfter | null;
  getRoom(roomId: string): RoomRecord | null;
  getRoomSummary(roomId: string): RoomSummary | null;
  listMembers(roomId: string): RoomMemberRecord[] | null;
  listRoomIdsForAgent(agentId: string): string[];
  getMember(roomId: string, agentId: string): RoomMemberRecord | null;
  postRoomMessage(input: PostRoomMessageStoreInput): RoomPostResult | null;
  addMember(input: AddRoomMemberStoreInput): RoomMemberChangeResult | null;
  removeMember(input: RemoveRoomMemberStoreInput): RoomMemberChangeResult | null;
  updateRoom(input: UpdateRoomStoreInput): RoomSummary | null;
  setPaused(input: SetRoomPausedStoreInput): RoomPauseChangeResult | null;
  markSeen(input: { roomId: string; seq?: number }): RoomSummary | null;
  deleteRoom(roomId: string): RoomDeleteResult | null;
  listUnreadMessages(roomId: string, agentId: string, limit?: number): RoomUnreadBatch | null;
  markUnreadMembersForWake(roomId: string): string[];
  getWakeMessage(
    roomId: string,
    agentId: string,
    afterSeq: number,
    throughSeq: number,
  ): RoomMessage | null;
  getOpenDelivery(roomId: string, agentId: string): RoomDeliveryRecord | null;
  getDelivery(roomId: string, agentId: string, deliveryId: string): RoomDeliveryRecord | null;
  listPendingDeliveries(roomId: string): Array<{ agentId: string; deliveryId: string }>;
  markPendingDeliveriesPaused(roomId: string, updatedAt: string): void;
  saveDelivery(input: SaveRoomDeliveryInput): RoomDeliveryRecord;
  markDeliveryAttempted(input: MarkRoomDeliveryAttemptInput): RoomDeliveryRecord | null;
  markDeliveryDelivered(input: MarkRoomDeliveryDeliveredInput): RoomDeliveryCompletion;
  markDeliveryFailed(input: MarkRoomDeliveryFailedInput): void;
  listRetryableDeliveries(): RoomDeliveryRecord[];
  listDueDeliveries(dueAt: string): RoomDeliveryRecord[];
  /** Wakes that have no open delivery, e.g. after a crash between message commit and scheduling. */
  listOrphanWakes(): Array<{ roomId: string; agentId: string }>;
  listPendingDispatchJobs(): RoomDispatchJobRecord[];
  markDispatchJobDelivered(roomId: string): void;
  listPendingWithdrawals(): PendingRoomWithdrawal[];
  clearPendingWithdrawals(entries: readonly PendingRoomWithdrawal[]): void;
  markMemberRead(input: { roomId: string; agentId: string; seq: number }): RoomMemberRecord | null;
  cleanupExpiredMetadata(input: CleanupRoomMetadataInput): CleanupRoomMetadataResult;
  removeAgentEverywhere(input: RemoveAgentFromRoomsStoreInput): AgentRoomRemovalResult[];
}
