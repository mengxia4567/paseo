import { randomUUID } from "node:crypto";
import type { RoomDetail, RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type { Logger } from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import {
  toQueuedSenderFromIdentity,
  type AgentMessageDelivery,
  type PromptCallerIdentity,
} from "../agent/agent-messages/index.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { DaemonDatabase } from "../database/index.js";
import { evaluateRoomAgentEligibility } from "./eligibility.js";
import { isRoomAgentRemovalError, RoomError } from "./errors.js";
import { createSqliteRoomStore } from "./internal/sqlite-store.js";
import { parseRoomMentions } from "./mentions.js";
import type { RoomListPage, RoomStore } from "./store.js";
import type {
  RoomDeliveryProvenance,
  RoomDeliveryRecord,
  RoomEvent,
  RoomPoster,
  RoomRecord,
  RoomUnreadBatch,
} from "./types.js";

const DEFAULT_DELIVERY_BATCH_SIZE = 50;
const DEFAULT_RETRY_BASE_DELAY_MS = 5_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 5 * 60_000;
const DEFAULT_RETRY_POLL_INTERVAL_MS = 5_000;
const DEFAULT_MAINTENANCE_INTERVAL_MS = 60 * 60_000;
const DELIVERED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface RoomServiceOptions {
  store: RoomStore;
  agentManager: Pick<AgentManager, "getAgent">;
  agentStorage: Pick<AgentStorage, "get">;
  delivery: () => Pick<AgentMessageDelivery, "enqueue" | "withdraw">;
  logger: Logger;
  now?: () => string;
  createRoomId?: () => string;
  createMessageId?: () => string;
  deliveryBatchSize?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  retryPollIntervalMs?: number;
  maintenanceIntervalMs?: number;
}

export interface CreateRoomServiceOptions extends Omit<RoomServiceOptions, "store"> {
  database: DaemonDatabase;
}

interface RoomActor {
  readonly agentId: string;
  readonly title: string;
}

interface DeliveryLaneOutcome {
  followUp: boolean;
  removeAgentId?: string;
}

interface DeliveryCandidate {
  room: RoomRecord;
  unread: RoomUnreadBatch;
  delivery: RoomDeliveryRecord;
}

interface WithdrawalRetry {
  agentId: string;
  deliveryId: string;
  attempts: number;
  nextRetryAtMs: number;
}

const NO_FOLLOW_UP: DeliveryLaneOutcome = { followUp: false };

export class RoomService {
  private readonly store: RoomStore;
  private readonly agentManager: RoomServiceOptions["agentManager"];
  private readonly agentStorage: RoomServiceOptions["agentStorage"];
  private readonly getDelivery: RoomServiceOptions["delivery"];
  private readonly logger: Logger;
  private readonly now: () => string;
  private readonly createRoomId: () => string;
  private readonly createMessageId: () => string;
  private readonly deliveryBatchSize: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly retryPollIntervalMs: number;
  private readonly maintenanceIntervalMs: number;
  private readonly listeners = new Set<(event: RoomEvent) => void>();
  private readonly roomLanes = new Map<string, Promise<void>>();
  private readonly deliveryAttempts = new Map<string, number>();
  private readonly withdrawalRetries = new Map<string, WithdrawalRetry>();
  private retrySweep: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: RoomServiceOptions) {
    this.store = options.store;
    this.agentManager = options.agentManager;
    this.agentStorage = options.agentStorage;
    this.getDelivery = options.delivery;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createRoomId = options.createRoomId ?? (() => `room_${randomUUID()}`);
    this.createMessageId = options.createMessageId ?? (() => `msg_${randomUUID()}`);
    this.deliveryBatchSize = options.deliveryBatchSize ?? DEFAULT_DELIVERY_BATCH_SIZE;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
    this.retryPollIntervalMs = options.retryPollIntervalMs ?? DEFAULT_RETRY_POLL_INTERVAL_MS;
    this.maintenanceIntervalMs = options.maintenanceIntervalMs ?? DEFAULT_MAINTENANCE_INTERVAL_MS;
  }

  subscribe(listener: (event: RoomEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listRooms(): RoomSummary[] {
    return this.store.listRooms();
  }

  listRoomsPage(input: { limit?: number; cursor?: string }): RoomListPage {
    return this.store.listRoomsPage(input);
  }

  listRoomMemberIds(roomId: string): string[] | null {
    return this.store.listMembers(roomId)?.map((member) => member.agentId) ?? null;
  }

  async createRoom(input: {
    name: string;
    purpose?: string | null;
    memberAgentIds?: readonly string[];
  }): Promise<RoomDetail> {
    const name = input.name.trim();
    if (!name) throw new RoomError("invalid_input", "Room name cannot be empty");
    const purpose = input.purpose?.trim() ? input.purpose.trim() : null;
    const uniqueAgentIds = [...new Set(input.memberAgentIds ?? [])];
    const actors = await Promise.all(
      uniqueAgentIds.map((agentId) => this.resolveEligibleAgent(agentId)),
    );
    const createdAt = this.now();
    const created = this.store.createRoom({
      id: this.createRoomId(),
      name,
      purpose,
      members: actors.map((actor) => ({ agentId: actor.agentId, title: actor.title })),
      createdAt,
      creationMessageId: this.createMessageId(),
    });
    this.emit({ type: "room.updated", payload: { room: detailSummary(created.detail) } });
    this.emit({
      type: "room.message",
      payload: {
        roomId: created.detail.id,
        message: created.message,
        room: detailSummary(created.detail),
      },
    });
    return created.detail;
  }

  inspectRoom(input: { roomId: string; beforeSeq?: number; limit?: number }): RoomDetail {
    const detail = this.store.inspectRoom(input);
    if (!detail) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    return detail;
  }

  async postRoomMessage(input: {
    roomId: string;
    text: string;
    clientMessageId?: string;
    poster: RoomPoster;
  }): Promise<{ message: RoomMessage; room: RoomSummary }> {
    if (input.text.trim().length === 0) {
      throw new RoomError("invalid_input", "Room message cannot be empty");
    }

    const committed = await this.runInRoomLane(input.roomId, async () => {
      const members = this.store.listMembers(input.roomId);
      if (!members) {
        throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      }

      let author: Parameters<RoomStore["postRoomMessage"]>[0]["author"];
      if (input.poster.kind === "agent") {
        const posterAgentId = input.poster.agentId;
        const member = members.find((candidate) => candidate.agentId === posterAgentId);
        if (!member) {
          throw new RoomError(
            "not_member",
            `Agent ${posterAgentId} is not a member of room ${input.roomId}`,
          );
        }
        await this.resolveEligibleAgent(posterAgentId);
        author = {
          kind: "agent",
          agentId: member.agentId,
          handle: member.handle,
          title: member.title,
        };
      } else {
        author = { kind: "human" };
      }

      const mentions = parseRoomMentions(input.text, members);
      const mentionedAgentIds = new Set(mentions.memberAgentIds);
      if (mentions.all) {
        for (const member of members) mentionedAgentIds.add(member.agentId);
      }
      let targetAgentIds: string[];
      if (input.poster.kind === "human") {
        targetAgentIds = mentions.explicit
          ? [...mentionedAgentIds]
          : members.map((member) => member.agentId);
      } else {
        mentionedAgentIds.delete(input.poster.agentId);
        targetAgentIds = [...mentionedAgentIds];
      }

      const posted = this.store.postRoomMessage({
        roomId: input.roomId,
        messageId: this.createMessageId(),
        text: input.text,
        author,
        ...(input.clientMessageId !== undefined ? { clientMessageId: input.clientMessageId } : {}),
        humanMentioned: input.poster.kind === "agent" && mentions.human,
        targetAgentIds,
        createdAt: this.now(),
      });
      if (!posted) {
        throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      }
      if (!posted.created) {
        return { posted, targets: [] as string[], identity: undefined };
      }

      this.emit({
        type: "room.message",
        payload: { roomId: input.roomId, message: posted.message, room: posted.room },
      });
      if (input.poster.kind === "agent" && mentions.human) {
        this.emit({
          type: "room.mention",
          payload: { roomId: input.roomId, room: posted.room, message: posted.message },
        });
      }
      return {
        posted,
        targets: posted.room.paused === "none" ? targetAgentIds : ([] as string[]),
        identity: input.poster.kind === "human" ? input.poster.identity : undefined,
      };
    });

    if (committed.targets.length > 0) {
      await this.deliverMembers(
        input.roomId,
        committed.targets,
        committed.identity ? { identity: committed.identity } : {},
      );
    }
    return { message: committed.posted.message, room: committed.posted.room };
  }

  async addMember(input: { roomId: string; agentId: string }): Promise<RoomSummary> {
    return this.runInRoomLane(input.roomId, async () => {
      if (this.store.listMembers(input.roomId) === null) {
        throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      }
      const actor = await this.resolveEligibleAgent(input.agentId);
      const result = this.store.addMember({
        roomId: input.roomId,
        agentId: actor.agentId,
        title: actor.title,
        messageId: this.createMessageId(),
        createdAt: this.now(),
      });
      if (!result) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      if (result.changed) {
        this.emit({
          type: "room.members_updated",
          payload: { roomId: input.roomId, members: result.members, room: result.room },
        });
        if (result.message) {
          this.emit({
            type: "room.message",
            payload: { roomId: input.roomId, message: result.message, room: result.room },
          });
        }
      }
      return result.room;
    });
  }

  async removeMember(input: { roomId: string; agentId: string }): Promise<RoomSummary> {
    return this.runInRoomLane(input.roomId, async () => {
      const members = this.store.listMembers(input.roomId);
      if (!members) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      if (!members.some((member) => member.agentId === input.agentId)) {
        throw new RoomError(
          "member_not_found",
          `Agent ${input.agentId} is not a member of room ${input.roomId}`,
        );
      }
      const result = this.store.removeMember({
        roomId: input.roomId,
        agentId: input.agentId,
        messageId: this.createMessageId(),
        createdAt: this.now(),
      });
      if (!result) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      await this.withdrawPendingDeliveries(result.pendingDeliveries);
      if (result.changed) {
        this.emit({
          type: "room.members_updated",
          payload: { roomId: input.roomId, members: result.members, room: result.room },
        });
        if (result.message) {
          this.emit({
            type: "room.message",
            payload: { roomId: input.roomId, message: result.message, room: result.room },
          });
        }
      }
      return result.room;
    });
  }

  async setPaused(input: {
    roomId: string;
    paused: boolean;
    identity?: PromptCallerIdentity;
  }): Promise<RoomSummary> {
    const committed = await this.runInRoomLane(input.roomId, async () => {
      const result = this.store.setPaused({
        roomId: input.roomId,
        paused: input.paused,
        messageId: this.createMessageId(),
        createdAt: this.now(),
      });
      if (!result) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      if (!result.changed) return { room: result.room, resumeMembers: [] as string[] };
      if (input.paused) {
        const pending = this.store.listPendingDeliveries(input.roomId);
        await this.withdrawPendingDeliveries(pending);
        this.store.markPendingDeliveriesPaused(input.roomId, this.now());
      }
      this.emit({ type: "room.updated", payload: { room: result.room } });
      if (result.message) {
        this.emit({
          type: "room.message",
          payload: { roomId: input.roomId, message: result.message, room: result.room },
        });
      }
      const resumeMembers =
        !input.paused && result.wasPaused ? this.store.markUnreadMembersForWake(input.roomId) : [];
      return { room: result.room, resumeMembers };
    });
    if (committed.resumeMembers.length > 0) {
      await this.deliverMembers(
        input.roomId,
        committed.resumeMembers,
        input.identity ? { identity: input.identity } : {},
      );
    }
    return committed.room;
  }

  async markSeen(input: { roomId: string; seq?: number }): Promise<RoomSummary> {
    return this.runInRoomLane(input.roomId, () => {
      const room = this.store.markSeen(input);
      if (!room) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      this.emit({ type: "room.updated", payload: { room } });
      return room;
    });
  }

  async deleteRoom(roomId: string): Promise<string> {
    return this.runInRoomLane(roomId, async () => {
      const result = this.store.deleteRoom(roomId);
      if (!result) throw new RoomError("room_not_found", `Room not found: ${roomId}`);
      await this.withdrawPendingDeliveries(result.pendingDeliveries);
      this.emit({
        type: "room.deleted",
        payload: { roomId, memberAgentIds: result.memberAgentIds },
      });
      return roomId;
    });
  }

  async readRoomAsAgent(input: {
    roomId: string;
    agentId: string;
    beforeSeq?: number;
    limit?: number;
  }): Promise<RoomDetail> {
    return this.runInRoomLane(input.roomId, async () => {
      const member = this.store.getMember(input.roomId, input.agentId);
      if (!member) {
        throw new RoomError(
          "not_member",
          `Agent ${input.agentId} is not a member of room ${input.roomId}`,
        );
      }
      const limit = input.limit ?? this.deliveryBatchSize;
      if (input.beforeSeq !== undefined) {
        const detail = this.store.inspectRoom({
          roomId: input.roomId,
          beforeSeq: input.beforeSeq,
          limit,
        });
        if (!detail) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
        return {
          ...detail,
          readMode: "history",
          readCursor: member.readCursor,
        };
      }

      const page = this.store.readMessagesAfter({
        roomId: input.roomId,
        afterSeq: member.readCursor,
        limit,
      });
      if (!page) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);

      let expectedSeq = member.readCursor + 1;
      const contiguous: RoomMessage[] = [];
      for (const message of page.messages) {
        if (message.seq !== expectedSeq) break;
        contiguous.push(message);
        expectedSeq = message.seq + 1;
      }
      const readCursor = contiguous.at(-1)?.seq ?? member.readCursor;
      if (readCursor > member.readCursor) {
        this.store.markMemberRead({
          roomId: input.roomId,
          agentId: input.agentId,
          seq: readCursor,
        });
      }
      const summary = this.store.getRoomSummary(input.roomId);
      if (!summary) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      const earliestSeq = contiguous[0]?.seq;
      const earlierCount = earliestSeq === undefined ? 0 : earliestSeq - 1;
      return {
        ...summary,
        messages: contiguous,
        hasEarlierMessages: earlierCount > 0,
        earlierCount,
        readMode: "unread",
        hasMoreUnread: page.hasMore || contiguous.length < page.messages.length,
        readCursor,
      };
    });
  }

  async removeAgent(agentId: string): Promise<void> {
    const roomIds = this.store.listRoomIdsForAgent(agentId);
    for (const roomId of roomIds) {
      await this.runInRoomLane(roomId, async () => {
        const result = this.store.removeMember({
          roomId,
          agentId,
          messageId: this.createMessageId(),
          createdAt: this.now(),
        });
        if (!result?.changed) return;
        await this.withdrawPendingDeliveries(result.pendingDeliveries);
        this.emit({
          type: "room.members_updated",
          payload: { roomId, members: result.members, room: result.room },
        });
        if (result.message) {
          this.emit({
            type: "room.message",
            payload: { roomId, message: result.message, room: result.room },
          });
        }
      });
    }
  }

  async start(): Promise<void> {
    if (this.closed) return;
    this.cleanupExpiredMetadata();
    this.ensureTimers();
    await this.trackRetrySweep(async () => {
      const retryable = this.store.listRetryableDeliveries();
      await this.withdrawPausedDeliveries(retryable);
      await this.deliverRetryRecords(retryable, { ignoreBackoff: true });
      await this.deliverOrphanWakes();
      await this.retryDueWithdrawals({ ignoreBackoff: true });
    });
  }

  async handleDeliveryDelivered(fingerprint: string): Promise<void> {
    const parsed = parseRoomDeliveryFingerprint(fingerprint);
    if (!parsed || this.closed) return;
    const delivery = this.store.getDelivery(parsed.roomId, parsed.agentId, parsed.deliveryId);
    if (!delivery || delivery.status === "delivered") return;

    const room = this.store.getRoom(parsed.roomId);
    const member = this.store.getMember(parsed.roomId, parsed.agentId);
    if (!room || !member) return;
    if (room.paused === "manual") {
      this.store.markDeliveryFailed({
        roomId: parsed.roomId,
        agentId: parsed.agentId,
        deliveryId: parsed.deliveryId,
        error: "Room paused",
        updatedAt: this.now(),
        nextRetryAt: null,
      });
      return;
    }

    try {
      await this.resolveEligibleAgent(parsed.agentId);
    } catch (error) {
      const isDomain = error instanceof RoomError;
      const attempt = Math.max(1, delivery.attempt);
      this.store.markDeliveryFailed({
        roomId: parsed.roomId,
        agentId: parsed.agentId,
        deliveryId: parsed.deliveryId,
        error: error instanceof Error ? error.message : String(error),
        updatedAt: this.now(),
        attempt,
        nextRetryAt: isDomain ? null : this.nextRetryAt(attempt),
      });
      this.logger.warn(
        { err: error, roomId: parsed.roomId, agentId: parsed.agentId },
        "Room delivery was not marked delivered",
      );
      if (!isDomain) this.ensureRetryTimer();
      if (isRoomAgentRemovalError(error)) {
        void this.removeAgent(parsed.agentId).catch((removeError) =>
          this.logger.warn(
            { err: removeError, agentId: parsed.agentId },
            "Failed to remove invalid room member",
          ),
        );
      }
      return;
    }

    const currentRoom = this.store.getRoom(parsed.roomId);
    const currentMember = this.store.getMember(parsed.roomId, parsed.agentId);
    if (!currentRoom || !currentMember || currentRoom.paused === "manual") {
      this.store.markDeliveryFailed({
        roomId: parsed.roomId,
        agentId: parsed.agentId,
        deliveryId: parsed.deliveryId,
        error: "Room state changed before delivery completion",
        updatedAt: this.now(),
        nextRetryAt: null,
      });
      return;
    }

    this.deliveryAttempts.delete(parsed.deliveryId);
    const result = this.store.markDeliveryDelivered({
      roomId: parsed.roomId,
      agentId: parsed.agentId,
      deliveryId: parsed.deliveryId,
      updatedAt: this.now(),
    });
    if (!result.memberPresent || result.roomPaused || !result.hasMoreWakes) return;
    void this.deliverMember(parsed.roomId, parsed.agentId).catch((error) =>
      this.logger.warn(
        { err: error, roomId: parsed.roomId, agentId: parsed.agentId },
        "Failed to deliver follow-up room messages",
      ),
    );
  }

  cleanupExpiredMetadata(at: string = this.now()): {
    deliveredDeliveries: number;
    idempotencyRecords: number;
  } {
    const nowMs = Date.parse(at);
    return this.store.cleanupExpiredMetadata({
      deliveredBefore: new Date(nowMs - DELIVERED_RETENTION_MS).toISOString(),
      idempotencyBefore: new Date(nowMs - IDEMPOTENCY_RETENTION_MS).toISOString(),
    });
  }

  async retryDueWork(): Promise<void> {
    if (this.closed) return;
    await this.trackRetrySweep(async () => {
      const due = this.store.listDueDeliveries(this.now());
      await this.deliverRetryRecords(due, { ignoreBackoff: false });
      await this.deliverOrphanWakes();
      await this.retryDueWithdrawals({ ignoreBackoff: false });
    });
  }

  private async trackRetrySweep(task: () => Promise<void>): Promise<void> {
    if (this.retrySweep) {
      await this.retrySweep;
      return;
    }
    let tracked!: Promise<void>;
    tracked = task().finally(() => {
      if (this.retrySweep === tracked) this.retrySweep = null;
    });
    this.retrySweep = tracked;
    await tracked;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearTimers();
    const pending: Promise<unknown>[] = [...this.roomLanes.values()];
    if (this.retrySweep) pending.push(this.retrySweep);
    await Promise.allSettled(pending);
    this.listeners.clear();
    this.deliveryAttempts.clear();
    this.withdrawalRetries.clear();
  }

  private async resolveEligibleAgent(agentId: string): Promise<RoomActor> {
    const stored = await this.agentStorage.get(agentId);
    const live = this.agentManager.getAgent(agentId);
    const result = evaluateRoomAgentEligibility({
      agentId,
      stored: stored ?? null,
      live: live ?? null,
    });
    if (!result.eligible) throw new RoomError(result.code, result.message);
    return { agentId, title: result.title };
  }

  private runInRoomLane<T>(roomId: string, operation: () => Promise<T> | T): Promise<T> {
    const previous = this.roomLanes.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.roomLanes.set(roomId, tail);
    return previous
      .catch(() => undefined)
      .then(operation)
      .finally(() => {
        release();
        if (this.roomLanes.get(roomId) === tail) this.roomLanes.delete(roomId);
      });
  }

  private async deliverMembers(
    roomId: string,
    agentIds: readonly string[],
    options: { identity?: PromptCallerIdentity; retryPending?: boolean } = {},
  ): Promise<void> {
    await Promise.allSettled(
      [...new Set(agentIds)].map((agentId) =>
        this.deliverMember(roomId, agentId, options).catch((error) =>
          this.logger.warn({ err: error, roomId, agentId }, "Failed to schedule room delivery"),
        ),
      ),
    );
  }

  private async deliverMember(
    roomId: string,
    agentId: string,
    options: {
      identity?: PromptCallerIdentity;
      retryPending?: boolean;
      ignoreBackoff?: boolean;
    } = {},
  ): Promise<void> {
    if (this.closed) return;
    const outcome = await this.runInRoomLane(roomId, () =>
      this.deliverMemberInLane(roomId, agentId, options),
    );
    if (outcome.removeAgentId) {
      await this.removeAgent(outcome.removeAgentId).catch((error) =>
        this.logger.warn(
          { err: error, agentId: outcome.removeAgentId },
          "Failed to remove invalid room member",
        ),
      );
    }
    if (outcome.followUp) {
      void this.deliverMember(roomId, agentId).catch((error) =>
        this.logger.warn(
          { err: error, roomId, agentId },
          "Failed to deliver follow-up room messages",
        ),
      );
    }
  }

  private async deliverMemberInLane(
    roomId: string,
    agentId: string,
    options: {
      identity?: PromptCallerIdentity;
      retryPending?: boolean;
      ignoreBackoff?: boolean;
    },
  ): Promise<DeliveryLaneOutcome> {
    const candidate = this.loadDeliveryCandidate(roomId, agentId, options);
    if (!candidate) return NO_FOLLOW_UP;
    const { room, unread, delivery } = candidate;

    const expectedRevision = room.revision;
    try {
      await this.resolveEligibleAgent(agentId);
    } catch (error) {
      return this.recordResolutionFailure(delivery, error);
    }

    const currentRoom = this.currentRoomForDelivery(roomId, agentId, expectedRevision);
    if (!currentRoom) {
      this.markDeliveryBoundaryFailure(delivery, "Room state changed before delivery");
      return NO_FOLLOW_UP;
    }

    const throughSeq = delivery.throughSeq;
    const promptMessages = unread.messages.filter(
      (message) =>
        message.seq <= throughSeq &&
        !(message.author.kind === "agent" && message.author.agentId === agentId),
    );
    if (promptMessages.length === 0) {
      if (this.withdrawalRetries.delete(`${agentId}\u0000${delivery.deliveryId}`)) {
        await this.withdrawDelivery(agentId, delivery.deliveryId, false);
      }
      const completed = this.store.markDeliveryDelivered({
        roomId,
        agentId,
        deliveryId: delivery.deliveryId,
        updatedAt: this.now(),
      });
      return {
        followUp: completed.memberPresent && !completed.roomPaused && completed.hasMoreWakes,
      };
    }
    return this.enqueuePreparedDelivery({
      room: currentRoom,
      unread,
      delivery,
      promptMessages,
      expectedRevision,
    });
  }

  private loadDeliveryCandidate(
    roomId: string,
    agentId: string,
    options: { identity?: PromptCallerIdentity; retryPending?: boolean; ignoreBackoff?: boolean },
  ): DeliveryCandidate | null {
    if (this.closed) return null;
    const room = this.store.getRoom(roomId);
    if (!room || room.paused === "manual") return null;
    if (!this.store.getMember(roomId, agentId)) return null;
    const unread = this.store.listUnreadMessages(roomId, agentId, this.deliveryBatchSize);
    if (!unread || unread.messages.length === 0) return null;

    let delivery = this.store.getOpenDelivery(roomId, agentId);
    if (delivery?.status === "pending" && !options.retryPending) return null;
    if (delivery?.status === "failed" && !options.retryPending && !options.ignoreBackoff) {
      const retryAt = delivery.nextRetryAt === null ? null : Date.parse(delivery.nextRetryAt);
      if (retryAt !== null && retryAt > Date.parse(this.now())) return null;
    }
    if (delivery) return { room, unread, delivery };

    const first = unread.messages[0]!;
    const last = unread.messages.at(-1)!;
    delivery = this.store.saveDelivery({
      roomId,
      agentId,
      deliveryId: roomDeliveryId(roomId, agentId, first.seq),
      fromSeq: first.seq,
      throughSeq: last.seq,
      provenance: this.resolveProvenance(unread, last.seq, options.identity),
      createdAt: this.now(),
    });
    return { room, unread, delivery };
  }

  private currentRoomForDelivery(
    roomId: string,
    agentId: string,
    expectedRevision: number,
  ): RoomRecord | null {
    const room = this.store.getRoom(roomId);
    if (!room || room.paused === "manual" || room.revision !== expectedRevision) return null;
    return this.store.getMember(roomId, agentId) ? room : null;
  }

  private markDeliveryBoundaryFailure(
    delivery: RoomDeliveryRecord,
    error: string,
    attempt?: number,
  ): void {
    this.store.markDeliveryFailed({
      roomId: delivery.roomId,
      agentId: delivery.agentId,
      deliveryId: delivery.deliveryId,
      error,
      updatedAt: this.now(),
      ...(attempt !== undefined ? { attempt } : {}),
      nextRetryAt: null,
    });
  }

  private async enqueuePreparedDelivery(input: {
    room: RoomRecord;
    unread: RoomUnreadBatch;
    delivery: RoomDeliveryRecord;
    promptMessages: RoomMessage[];
    expectedRevision: number;
  }): Promise<DeliveryLaneOutcome> {
    const { room, unread, delivery, promptMessages, expectedRevision } = input;
    const throughSeq = delivery.throughSeq;
    const hasMoreUnread = unread.hasMore || (unread.messages.at(-1)?.seq ?? 0) > throughSeq;
    const prompt = formatRoomDeliveryPrompt({
      room,
      members: this.store.listMembers(room.id) ?? [],
      messages: promptMessages,
      hasMoreUnread,
    });
    const fingerprint = roomDeliveryFingerprint({
      roomId: room.id,
      agentId: delivery.agentId,
      deliveryId: delivery.deliveryId,
      throughSeq,
    });
    let attempt: number;
    try {
      attempt = this.beginDeliveryAttempt(delivery);
    } catch (error) {
      this.logger.warn(
        { err: error, roomId: room.id, agentId: delivery.agentId },
        "Failed to begin room delivery attempt",
      );
      return NO_FOLLOW_UP;
    }
    try {
      const receipt = await this.getDelivery().enqueue({
        recipientId: delivery.agentId,
        messageId: delivery.deliveryId,
        fingerprint,
        text: prompt,
        ...(delivery.provenance.source ? { source: delivery.provenance.source } : {}),
        ...(delivery.provenance.author ? { author: delivery.provenance.author } : {}),
        activeTurnBehavior: "queue",
        clearPendingPermissions: false,
        unarchive: false,
      });

      if (!this.currentRoomForDelivery(room.id, delivery.agentId, expectedRevision)) {
        this.deliveryAttempts.delete(delivery.deliveryId);
        await this.withdrawDelivery(delivery.agentId, delivery.deliveryId, true);
        this.markDeliveryBoundaryFailure(
          delivery,
          "Room state changed during delivery enqueue",
          attempt,
        );
        return NO_FOLLOW_UP;
      }

      this.withdrawalRetries.delete(`${delivery.agentId}\u0000${delivery.deliveryId}`);
      void receipt.dispatched.catch((error) => {
        this.failDeliveryAttempt({
          roomId: room.id,
          agentId: delivery.agentId,
          deliveryId: delivery.deliveryId,
          attempt,
          error,
        });
      });
      return NO_FOLLOW_UP;
    } catch (error) {
      this.failDeliveryAttempt({
        roomId: room.id,
        agentId: delivery.agentId,
        deliveryId: delivery.deliveryId,
        attempt,
        error,
      });
      return NO_FOLLOW_UP;
    }
  }

  private recordResolutionFailure(
    delivery: RoomDeliveryRecord,
    error: unknown,
  ): DeliveryLaneOutcome {
    const attempt =
      this.store.markDeliveryAttempted({
        roomId: delivery.roomId,
        agentId: delivery.agentId,
        deliveryId: delivery.deliveryId,
        updatedAt: this.now(),
      })?.attempt ?? delivery.attempt + 1;
    const domainError = error instanceof RoomError;
    const errorMessage = error instanceof Error ? error.message : String(error);
    this.store.markDeliveryFailed({
      roomId: delivery.roomId,
      agentId: delivery.agentId,
      deliveryId: delivery.deliveryId,
      error: errorMessage,
      updatedAt: this.now(),
      attempt,
      nextRetryAt: domainError ? null : this.nextRetryAt(attempt),
    });
    this.logger.warn(
      { err: error, roomId: delivery.roomId, agentId: delivery.agentId, attempt },
      "Room recipient could not be resolved",
    );
    if (!domainError) this.ensureRetryTimer();
    return {
      followUp: false,
      ...(isRoomAgentRemovalError(error) ? { removeAgentId: delivery.agentId } : {}),
    };
  }

  private beginDeliveryAttempt(delivery: RoomDeliveryRecord): number {
    const attempted = this.store.markDeliveryAttempted({
      roomId: delivery.roomId,
      agentId: delivery.agentId,
      deliveryId: delivery.deliveryId,
      updatedAt: this.now(),
    });
    const attempt = attempted?.attempt ?? delivery.attempt + 1;
    this.deliveryAttempts.set(delivery.deliveryId, attempt);
    return attempt;
  }

  private failDeliveryAttempt(input: {
    roomId: string;
    agentId: string;
    deliveryId: string;
    attempt: number;
    error: unknown;
  }): void {
    if (this.deliveryAttempts.get(input.deliveryId) !== input.attempt) return;
    this.deliveryAttempts.delete(input.deliveryId);
    this.store.markDeliveryFailed({
      roomId: input.roomId,
      agentId: input.agentId,
      deliveryId: input.deliveryId,
      error: input.error instanceof Error ? input.error.message : String(input.error),
      updatedAt: this.now(),
      attempt: input.attempt,
      nextRetryAt: this.nextRetryAt(input.attempt),
    });
    this.logger.warn(
      { err: input.error, ...input },
      "Room message delivery failed; messages remain stored",
    );
    this.ensureRetryTimer();
  }

  private resolveProvenance(
    unread: RoomUnreadBatch,
    throughSeq: number,
    identity?: PromptCallerIdentity,
  ): RoomDeliveryProvenance {
    const wakeMessage = this.store.getWakeMessage(
      unread.room.id,
      unread.member.agentId,
      unread.member.readCursor,
      throughSeq,
    );
    const trigger =
      wakeMessage ?? unread.messages.findLast((message) => message.seq <= throughSeq) ?? null;
    if (trigger?.author.kind === "agent") {
      return {
        source: {
          kind: "agent-message",
          agentId: trigger.author.agentId,
          title: trigger.author.title,
        },
      };
    }
    const author = identity ? toQueuedSenderFromIdentity(identity) : undefined;
    return { source: null, ...(author ? { author } : {}) };
  }

  private async withdrawPendingDeliveries(
    deliveries: ReadonlyArray<{ agentId: string; deliveryId: string }>,
  ): Promise<void> {
    for (const pending of deliveries) {
      await this.withdrawDelivery(pending.agentId, pending.deliveryId, true);
    }
  }

  private async withdrawPausedDeliveries(deliveries: readonly RoomDeliveryRecord[]): Promise<void> {
    for (const delivery of deliveries) {
      if (this.store.getRoom(delivery.roomId)?.paused !== "manual") continue;
      await this.withdrawDelivery(delivery.agentId, delivery.deliveryId, true);
    }
  }

  private async withdrawDelivery(
    agentId: string,
    deliveryId: string,
    retryOnFailure: boolean,
  ): Promise<boolean> {
    const key = `${agentId}\u0000${deliveryId}`;
    try {
      const delivery = this.getDelivery();
      this.deliveryAttempts.delete(deliveryId);
      const result = await delivery.withdraw(agentId, deliveryId);
      if (result.status === "already_dispatching") {
        this.logger.warn(
          { agentId, deliveryId },
          "Room delivery was already dispatching and could not be withdrawn",
        );
      }
      this.withdrawalRetries.delete(key);
      return result.status !== "already_dispatching";
    } catch (error) {
      this.logger.warn(
        { err: error, agentId, deliveryId },
        "Failed to withdraw pending room delivery",
      );
      if (retryOnFailure) this.scheduleWithdrawalRetry(agentId, deliveryId);
      return false;
    }
  }

  private scheduleWithdrawalRetry(agentId: string, deliveryId: string): void {
    const key = `${agentId}\u0000${deliveryId}`;
    const attempts = (this.withdrawalRetries.get(key)?.attempts ?? 0) + 1;
    this.withdrawalRetries.set(key, {
      agentId,
      deliveryId,
      attempts,
      nextRetryAtMs: this.nowMs() + this.retryDelayMs(attempts),
    });
    this.ensureRetryTimer();
  }

  private async retryDueWithdrawals(options: { ignoreBackoff: boolean }): Promise<void> {
    const nowMs = this.nowMs();
    for (const [key, retry] of this.withdrawalRetries) {
      if (!options.ignoreBackoff && retry.nextRetryAtMs > nowMs) continue;
      const withdrawn = await this.withdrawDelivery(retry.agentId, retry.deliveryId, true);
      if (withdrawn) this.withdrawalRetries.delete(key);
    }
  }

  private async deliverRetryRecords(
    records: readonly RoomDeliveryRecord[],
    options: { ignoreBackoff: boolean },
  ): Promise<void> {
    const pairs = new Map<string, { roomId: string; agentId: string }>();
    for (const record of records) {
      pairs.set(`${record.roomId}\u0000${record.agentId}`, {
        roomId: record.roomId,
        agentId: record.agentId,
      });
    }
    await Promise.allSettled(
      [...pairs.values()].map((pair) =>
        this.deliverMember(pair.roomId, pair.agentId, {
          retryPending: true,
          ignoreBackoff: options.ignoreBackoff,
        }).catch((error) =>
          this.logger.warn({ err: error, ...pair }, "Failed to retry room delivery"),
        ),
      ),
    );
  }

  private async deliverOrphanWakes(): Promise<void> {
    const wakes = this.store.listOrphanWakes();
    if (wakes.length === 0) return;
    await Promise.allSettled(
      wakes.map(({ roomId, agentId }) =>
        this.deliverMember(roomId, agentId, {
          retryPending: true,
          ignoreBackoff: true,
        }).catch((error) =>
          this.logger.warn({ err: error, roomId, agentId }, "Failed to schedule orphan room wake"),
        ),
      ),
    );
  }

  private ensureTimers(): void {
    this.ensureRetryTimer();
    if (!this.maintenanceTimer && this.maintenanceIntervalMs > 0) {
      this.maintenanceTimer = setInterval(() => {
        try {
          this.cleanupExpiredMetadata();
        } catch (error) {
          this.logger.warn({ err: error }, "Room metadata cleanup failed");
        }
      }, this.maintenanceIntervalMs);
      this.maintenanceTimer.unref?.();
    }
  }

  private ensureRetryTimer(): void {
    if (this.retryTimer || this.retryPollIntervalMs <= 0) return;
    this.retryTimer = setInterval(() => {
      void this.retryDueWork().catch((error) =>
        this.logger.warn({ err: error }, "Room delivery retry sweep failed"),
      );
    }, this.retryPollIntervalMs);
    this.retryTimer.unref?.();
  }

  private clearTimers(): void {
    if (this.retryTimer) clearInterval(this.retryTimer);
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.retryTimer = null;
    this.maintenanceTimer = null;
  }

  private nowMs(): number {
    const parsed = Date.parse(this.now());
    return Number.isFinite(parsed) ? parsed : Date.now();
  }

  private retryDelayMs(attempt: number): number {
    const exponent = Math.min(Math.max(0, attempt - 1), 30);
    return Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * 2 ** exponent);
  }

  private nextRetryAt(attempt: number): string {
    return new Date(this.nowMs() + this.retryDelayMs(attempt)).toISOString();
  }

  private emit(event: RoomEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn({ err: error, eventType: event.type }, "Room event listener failed");
      }
    }
  }
}

export function createRoomService(options: CreateRoomServiceOptions): RoomService {
  return new RoomService({
    ...options,
    store: createSqliteRoomStore(options.database),
  });
}

function detailSummary(detail: RoomDetail): RoomSummary {
  return {
    id: detail.id,
    name: detail.name,
    purpose: detail.purpose,
    paused: detail.paused,
    members: detail.members,
    unreadMentionCount: detail.unreadMentionCount,
    lastMessage: detail.lastMessage,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    ...(detail.revision !== undefined ? { revision: detail.revision } : {}),
  };
}

function roomDeliveryId(roomId: string, agentId: string, fromSeq: number): string {
  return `room-delivery:${encodeURIComponent(roomId)}:${encodeURIComponent(agentId)}:${fromSeq}`;
}

function roomDeliveryFingerprint(input: {
  roomId: string;
  agentId: string;
  deliveryId: string;
  throughSeq: number;
}): string {
  return JSON.stringify({
    kind: "room-delivery",
    roomId: input.roomId,
    agentId: input.agentId,
    deliveryId: input.deliveryId,
    throughSeq: input.throughSeq,
  });
}

function parseRoomDeliveryFingerprint(
  fingerprint: string,
): { roomId: string; agentId: string; deliveryId: string } | null {
  try {
    const parsed = JSON.parse(fingerprint) as {
      kind?: unknown;
      roomId?: unknown;
      agentId?: unknown;
      deliveryId?: unknown;
    };
    if (
      parsed.kind !== "room-delivery" ||
      typeof parsed.roomId !== "string" ||
      typeof parsed.agentId !== "string" ||
      typeof parsed.deliveryId !== "string"
    ) {
      return null;
    }
    return {
      roomId: parsed.roomId,
      agentId: parsed.agentId,
      deliveryId: parsed.deliveryId,
    };
  } catch {
    return null;
  }
}

function formatRoomDeliveryPrompt(input: {
  room: { id: string; name: string; purpose: string | null };
  members: Array<{ handle: string; title: string }>;
  messages: RoomMessage[];
  hasMoreUnread: boolean;
}): string {
  const lines: string[] = [
    `You have unread messages in Paseo Room "${input.room.name}" (roomId: ${input.room.id}).`,
  ];
  if (input.room.purpose) {
    lines.push(`Purpose: ${input.room.purpose}`);
  }
  if (input.members.length > 0) {
    lines.push(
      `Members: ${input.members
        .map((member) => `@${member.handle}${member.title ? ` (${member.title})` : ""}`)
        .join(", ")}`,
    );
  }
  lines.push("", "Unread messages:");
  for (const message of input.messages) {
    lines.push(`[#${message.seq}] ${formatMessageAuthor(message)}: ${message.text}`);
  }
  if (input.hasMoreUnread) {
    lines.push(
      "",
      "More unread messages remain after this batch. Use room_read without beforeSeq to read the next contiguous unread page.",
    );
  }
  lines.push(
    "",
    `Reply in this room with the room_post tool using roomId "${input.room.id}" instead of a normal reply here. Mention members with @handle, @all, or @human. Use room_read to inspect earlier room history.`,
  );
  return lines.join("\n");
}

function formatMessageAuthor(message: RoomMessage): string {
  switch (message.author.kind) {
    case "human":
      return "Human";
    case "system":
      return "System";
    case "agent":
      return `@${message.author.handle}${message.author.title ? ` (${message.author.title})` : ""}`;
  }
}
