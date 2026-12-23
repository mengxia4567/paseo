import { randomUUID } from "node:crypto";
import type {
  RoomActivity,
  RoomDetail,
  RoomMember,
  RoomMessage,
  RoomSummary,
} from "@getpaseo/protocol/rooms/types";
import type { Logger } from "pino";
import type { AgentManager, AgentManagerEvent } from "../agent/agent-manager.js";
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
import { parseRoomMentions, type ParsedRoomMentions } from "./mentions.js";
import type { RoomListPage, RoomStore } from "./store.js";
import type {
  RoomDeliveryProvenance,
  RoomDeliveryRecord,
  RoomEvent,
  RoomMemberRecord,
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
  agentManager: Pick<AgentManager, "getAgent"> & Partial<Pick<AgentManager, "subscribe">>;
  agentStorage: Pick<AgentStorage, "get">;
  delivery: () => Pick<AgentMessageDelivery, "enqueue" | "withdraw">;
  createRoomDispatcher?: (input: {
    roomId: string;
    roomName: string;
    workspaceId: string;
    cwd?: string;
    profileId?: string;
    title?: string;
  }) => Promise<{ agentId: string; title: string } | null>;
  archiveRoomDispatcher?: (agentId: string) => Promise<void>;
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
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly role?: string;
}

interface ActiveRoomTurn {
  roomId: string;
  agentId: string;
  handle: string;
  title: string;
  deliveryId: string;
  replyToSeq: number;
  turnId?: string;
  text: string;
  committed: boolean;
  updatedAt: string;
}

interface PendingRoomDeliveryRef {
  roomId: string;
  agentId: string;
  deliveryId: string;
  replyToSeq: number;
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
  private readonly createRoomDispatcher: RoomServiceOptions["createRoomDispatcher"];
  private readonly archiveRoomDispatcher: RoomServiceOptions["archiveRoomDispatcher"];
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
  private readonly pendingDeliveryRefs = new Map<string, PendingRoomDeliveryRef>();
  private readonly activeTurns = new Map<string, ActiveRoomTurn>();
  private readonly activeTurnsByRoom = new Map<string, Map<string, ActiveRoomTurn>>();
  private unsubscribeAgentEvents: (() => void) | null = null;
  private dispatchFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private retrySweep: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: RoomServiceOptions) {
    this.store = options.store;
    this.agentManager = options.agentManager;
    this.agentStorage = options.agentStorage;
    this.getDelivery = options.delivery;
    this.createRoomDispatcher = options.createRoomDispatcher;
    this.archiveRoomDispatcher = options.archiveRoomDispatcher;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createRoomId = options.createRoomId ?? (() => `room_${randomUUID()}`);
    this.createMessageId = options.createMessageId ?? (() => `msg_${randomUUID()}`);
    this.deliveryBatchSize = options.deliveryBatchSize ?? DEFAULT_DELIVERY_BATCH_SIZE;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
    this.retryPollIntervalMs = options.retryPollIntervalMs ?? DEFAULT_RETRY_POLL_INTERVAL_MS;
    this.maintenanceIntervalMs = options.maintenanceIntervalMs ?? DEFAULT_MAINTENANCE_INTERVAL_MS;
    if (this.agentManager.subscribe) {
      this.unsubscribeAgentEvents = this.agentManager.subscribe((event) => {
        this.handleAgentManagerEvent(event);
      });
    }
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
    description?: string | null;
    memberAgentIds?: readonly string[];
    dispatch?: {
      profileId?: string;
      workspaceId?: string;
      cwd?: string;
      title?: string;
    };
  }): Promise<RoomDetail> {
    const name = input.name.trim();
    if (!name) throw new RoomError("invalid_input", "Room name cannot be empty");
    if (this.store.listRooms().some((room) => room.name === name)) {
      throw new RoomError("room_name_conflict", `Room name already exists: ${name}`);
    }
    const description =
      input.description?.trim() || (input.purpose?.trim() ? input.purpose.trim() : null);
    const purpose = input.purpose?.trim() || description;
    const uniqueAgentIds = [...new Set(input.memberAgentIds ?? [])];
    const actors = await Promise.all(
      uniqueAgentIds.map((agentId) => this.resolveEligibleAgent(agentId)),
    );
    const createdAt = this.now();
    const roomId = this.createRoomId();
    let dispatchActor: RoomActor | null = null;
    if (input.dispatch) {
      dispatchActor = await this.createDispatcherForRoom({
        roomId,
        roomName: name,
        preferredWorkspaceId: input.dispatch.workspaceId,
        preferredCwd: input.dispatch.cwd,
        profileId: input.dispatch.profileId,
        title: input.dispatch.title,
        fallbackActors: actors,
      });
    }
    const members = dispatchActor ? [dispatchActor, ...actors] : actors;
    let created: ReturnType<RoomStore["createRoom"]>;
    try {
      created = this.store.createRoom({
        id: roomId,
        name,
        purpose,
        description,
        descriptionUpdatedAt: description ? createdAt : null,
        descriptionUpdatedBy: description ? "human" : null,
        members: members.map((actor) => ({
          agentId: actor.agentId,
          title: actor.title,
          role: actor.role ?? "member",
        })),
        dispatchAnalysisAgentIds:
          dispatchActor && actors.length > 0 ? actors.map((actor) => actor.agentId) : [],
        createdAt,
        creationMessageId: this.createMessageId(),
      });
    } catch (error) {
      if (dispatchActor && this.archiveRoomDispatcher) {
        await this.archiveRoomDispatcher(dispatchActor.agentId).catch((archiveError) =>
          this.logger.warn(
            { err: archiveError, roomId, agentId: dispatchActor?.agentId },
            "Failed to archive orphan room dispatcher",
          ),
        );
      }
      throw error;
    }
    this.emit({ type: "room.updated", payload: { room: detailSummary(created.detail) } });
    this.emit({
      type: "room.message",
      payload: {
        roomId: created.detail.id,
        message: created.message,
        room: detailSummary(created.detail),
      },
    });
    if (created.detail.members.some((member) => member.role === "dispatch")) {
      this.scheduleDispatchFlush();
    }
    return created.detail;
  }

  inspectRoom(input: { roomId: string; beforeSeq?: number; limit?: number }): RoomDetail {
    const detail = this.store.inspectRoom(input);
    if (!detail) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    const activities = this.listRoomActivities(input.roomId);
    return activities.length > 0 ? { ...detail, activities } : detail;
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

      const { author, activeTurn } = await this.resolveRoomPoster(
        input.roomId,
        input.poster,
        members,
      );
      const mentions = parseRoomMentions(input.text, members);
      const targetAgentIds = resolveRoomTargetAgentIds(members, input.poster, mentions);

      const posted = this.store.postRoomMessage({
        roomId: input.roomId,
        messageId: this.createMessageId(),
        text: input.text,
        author,
        ...(input.clientMessageId !== undefined ? { clientMessageId: input.clientMessageId } : {}),
        humanMentioned: input.poster.kind === "agent" && mentions.human,
        targetAgentIds,
        ...(activeTurn
          ? { replyToSeq: activeTurn.replyToSeq, deliveryId: activeTurn.deliveryId }
          : {}),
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
      if (activeTurn) {
        activeTurn.committed = true;
        this.emitRoomActivity(activeTurn, "done", { messageId: posted.message.id });
        this.clearActiveTurn(activeTurn.agentId, activeTurn);
      }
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

  private async resolveRoomPoster(
    roomId: string,
    poster: RoomPoster,
    members: readonly RoomMemberRecord[],
  ): Promise<{
    author: Parameters<RoomStore["postRoomMessage"]>[0]["author"];
    activeTurn?: ActiveRoomTurn;
  }> {
    if (poster.kind === "human") {
      return { author: { kind: "human" } };
    }
    const member = members.find((candidate) => candidate.agentId === poster.agentId);
    if (!member) {
      throw new RoomError(
        "not_member",
        `Agent ${poster.agentId} is not a member of room ${roomId}`,
      );
    }
    await this.resolveEligibleAgent(poster.agentId);
    const candidate = this.activeTurns.get(poster.agentId);
    return {
      author: {
        kind: "agent",
        agentId: member.agentId,
        handle: member.handle,
        title: member.title,
      },
      ...(candidate?.roomId === roomId ? { activeTurn: candidate } : {}),
    };
  }

  async addMember(input: { roomId: string; agentId: string }): Promise<RoomSummary> {
    return this.runInRoomLane(input.roomId, async () => {
      const room = this.store.getRoom(input.roomId);
      const members = this.store.listMembers(input.roomId);
      if (!room || members === null) {
        throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      }
      if (members.some((member) => member.agentId === input.agentId)) {
        const existing = this.store.getRoomSummary(input.roomId);
        if (!existing) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
        return existing;
      }
      const actor = await this.resolveEligibleAgent(input.agentId);
      if (!members.some((member) => member.role === "dispatch")) {
        try {
          const dispatchActor = await this.createDispatcherForRoom({
            roomId: input.roomId,
            roomName: room.name,
            fallbackActors: [actor],
          });
          if (dispatchActor) {
            const dispatchResult = this.store.addMember({
              roomId: input.roomId,
              agentId: dispatchActor.agentId,
              title: dispatchActor.title,
              role: "dispatch",
              messageId: this.createMessageId(),
              createdAt: this.now(),
            });
            if (dispatchResult?.changed) this.emitMemberChange(input.roomId, dispatchResult);
          }
        } catch (error) {
          this.logger.warn(
            { err: error, roomId: input.roomId, agentId: input.agentId },
            "Failed to create room dispatcher while adding member",
          );
        }
      }
      const hasDispatch = (this.store.listMembers(input.roomId) ?? []).some(
        (member) => member.role === "dispatch",
      );
      const result = this.store.addMember({
        roomId: input.roomId,
        agentId: actor.agentId,
        title: actor.title,
        enqueueDispatchAnalysis: hasDispatch,
        messageId: this.createMessageId(),
        createdAt: this.now(),
      });
      if (!result) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
      if (result.changed) {
        this.emitMemberChange(input.roomId, result);
        if (result.addedAgentIds?.length) this.scheduleDispatchFlush();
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
      const withdrawn = await this.withdrawPendingDeliveries(result.pendingDeliveries);
      this.store.clearPendingWithdrawals(
        withdrawn.map((delivery) => ({
          roomId: input.roomId,
          agentId: delivery.agentId,
          deliveryId: delivery.deliveryId,
        })),
      );
      const active = this.activeTurns.get(input.agentId);
      if (active?.roomId === input.roomId) {
        this.emitRoomActivity(active, "done");
        this.clearActiveTurn(input.agentId, active);
      }
      if (result.changed) {
        this.emitMemberChange(input.roomId, result);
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
    if (!input.paused) this.scheduleDispatchFlush();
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

  async updateRoom(input: {
    roomId: string;
    name?: string;
    description?: string | null;
    expectedRevision?: number;
    updatedBy?: string;
  }): Promise<RoomSummary> {
    return this.runInRoomLane(input.roomId, () => this.applyRoomUpdate(input));
  }

  async updateRoomDescriptionAsAgent(input: {
    roomId: string;
    agentId: string;
    description: string;
    expectedRevision?: number;
  }): Promise<RoomSummary> {
    return this.runInRoomLane(input.roomId, () => {
      const member = this.store.getMember(input.roomId, input.agentId);
      if (!member) {
        throw new RoomError(
          "not_member",
          `Agent ${input.agentId} is not a member of room ${input.roomId}`,
        );
      }
      if (member.role !== "dispatch") {
        throw new RoomError(
          "invalid_input",
          "Only the room dispatch agent can update the maintained room description",
        );
      }
      return this.applyRoomUpdate({
        roomId: input.roomId,
        description: input.description,
        expectedRevision: input.expectedRevision,
        updatedBy: `agent:${input.agentId}`,
      });
    });
  }

  private applyRoomUpdate(input: {
    roomId: string;
    name?: string;
    description?: string | null;
    expectedRevision?: number;
    updatedBy?: string;
  }): RoomSummary {
    const room = this.store.updateRoom({
      roomId: input.roomId,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      ...(input.updatedBy !== undefined ? { updatedBy: input.updatedBy } : {}),
      updatedAt: this.now(),
    });
    if (!room) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    if (input.description !== undefined && !input.updatedBy?.startsWith("agent:")) {
      this.store.markDispatchJobDelivered(input.roomId);
    }
    this.emit({ type: "room.updated", payload: { room } });
    return room;
  }

  async deleteRoom(roomId: string): Promise<string> {
    return this.runInRoomLane(roomId, async () => {
      const dispatchAgentIds = (this.store.listMembers(roomId) ?? [])
        .filter((member) => member.role === "dispatch")
        .map((member) => member.agentId);
      const result = this.store.deleteRoom(roomId);
      if (!result) throw new RoomError("room_not_found", `Room not found: ${roomId}`);
      const withdrawn = await this.withdrawPendingDeliveries(result.pendingDeliveries);
      this.store.clearPendingWithdrawals(
        withdrawn.map((delivery) => ({
          roomId,
          agentId: delivery.agentId,
          deliveryId: delivery.deliveryId,
        })),
      );
      this.clearActiveTurnsForRoom(roomId);
      this.emit({
        type: "room.deleted",
        payload: { roomId, memberAgentIds: result.memberAgentIds },
      });
      if (this.archiveRoomDispatcher) {
        for (const agentId of dispatchAgentIds) {
          await this.archiveRoomDispatcher(agentId).catch((error) =>
            this.logger.warn(
              { err: error, roomId, agentId },
              "Failed to archive room dispatcher after room deletion",
            ),
          );
        }
      }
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
        const withdrawn = await this.withdrawPendingDeliveries(result.pendingDeliveries);
        this.store.clearPendingWithdrawals(
          withdrawn.map((delivery) => ({
            roomId,
            agentId: delivery.agentId,
            deliveryId: delivery.deliveryId,
          })),
        );
        const active = this.activeTurns.get(agentId);
        if (active?.roomId === roomId) {
          this.emitRoomActivity(active, "done");
          this.clearActiveTurn(agentId, active);
        }
        this.emitMemberChange(roomId, result);
      });
    }
  }

  async start(): Promise<void> {
    if (this.closed) return;
    this.cleanupExpiredMetadata();
    this.ensureTimers();
    await this.trackRetrySweep(async () => {
      await this.recoverPendingWithdrawals();
      const retryable = this.store.listRetryableDeliveries();
      await this.withdrawPausedDeliveries(retryable);
      await this.deliverRetryRecords(retryable, { ignoreBackoff: true });
      await this.deliverOrphanWakes();
      await this.retryDueWithdrawals({ ignoreBackoff: true });
      await this.flushDispatchJobs();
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
      this.pendingDeliveryRefs.delete(this.pendingRefKey(parsed.agentId, parsed.deliveryId));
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
      this.pendingDeliveryRefs.delete(this.pendingRefKey(parsed.agentId, parsed.deliveryId));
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
      this.pendingDeliveryRefs.delete(this.pendingRefKey(parsed.agentId, parsed.deliveryId));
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
      await this.flushDispatchJobs();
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
    if (this.dispatchFlushTimer) clearTimeout(this.dispatchFlushTimer);
    this.dispatchFlushTimer = null;
    this.unsubscribeAgentEvents?.();
    this.unsubscribeAgentEvents = null;
    const pending: Promise<unknown>[] = [...this.roomLanes.values()];
    if (this.retrySweep) pending.push(this.retrySweep);
    await Promise.allSettled(pending);
    this.listeners.clear();
    this.deliveryAttempts.clear();
    this.withdrawalRetries.clear();
    this.pendingDeliveryRefs.clear();
    this.activeTurns.clear();
    this.activeTurnsByRoom.clear();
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
    return {
      agentId,
      title: result.title,
      workspaceId: stored?.workspaceId ?? live?.workspaceId,
      cwd: stored?.cwd ?? live?.cwd,
    };
  }

  private async createDispatcherForRoom(input: {
    roomId: string;
    roomName: string;
    preferredWorkspaceId?: string;
    preferredCwd?: string;
    profileId?: string;
    title?: string;
    fallbackActors?: readonly RoomActor[];
  }): Promise<RoomActor | null> {
    if (!this.createRoomDispatcher) return null;
    const fallback = input.fallbackActors?.find((actor) => actor.workspaceId && actor.cwd);
    const workspaceId = input.preferredWorkspaceId ?? fallback?.workspaceId;
    const cwd = input.preferredCwd ?? fallback?.cwd;
    if (!workspaceId) return null;
    const created = await this.createRoomDispatcher({
      roomId: input.roomId,
      roomName: input.roomName,
      workspaceId,
      ...(cwd ? { cwd } : {}),
      ...(input.profileId ? { profileId: input.profileId } : {}),
      ...(input.title ? { title: input.title } : {}),
    });
    if (!created) return null;
    return {
      agentId: created.agentId,
      title: created.title,
      workspaceId,
      ...(cwd ? { cwd } : {}),
      role: "dispatch",
    };
  }

  private scheduleDispatchFlush(): void {
    if (this.closed || this.dispatchFlushTimer) return;
    this.dispatchFlushTimer = setTimeout(() => {
      this.dispatchFlushTimer = null;
      void this.flushDispatchJobs().catch((error) =>
        this.logger.warn({ err: error }, "Failed to schedule room dispatch analysis"),
      );
    }, 50);
    this.dispatchFlushTimer.unref?.();
  }

  private async flushDispatchJobs(): Promise<void> {
    if (this.closed) return;
    for (const job of this.store.listPendingDispatchJobs()) {
      const room = this.store.getRoom(job.roomId);
      if (!room || room.paused === "manual") continue;
      const members = this.store.listMembers(job.roomId) ?? [];
      const dispatcher = members.find((member) => member.role === "dispatch");
      if (!dispatcher) continue;
      try {
        await this.resolveEligibleAgent(dispatcher.agentId);
      } catch (error) {
        if (error instanceof RoomError && error.code !== "agent_not_found") {
          this.store.markDispatchJobDelivered(room.id);
        }
        this.logger.warn(
          { err: error, roomId: room.id, dispatcherAgentId: dispatcher.agentId },
          "Room dispatcher is unavailable",
        );
        continue;
      }
      const added = job.addedAgentIds
        .map((agentId) => members.find((member) => member.agentId === agentId))
        .filter((member): member is NonNullable<typeof member> => Boolean(member));
      if (added.length === 0) {
        this.store.markDispatchJobDelivered(job.roomId);
        continue;
      }
      const prompt = formatRoomDispatchPrompt({ room, addedMembers: added });
      const messageId = `room-dispatch:${room.id}:${job.targetRevision}`;
      const fingerprint = JSON.stringify({
        kind: "room-dispatch",
        roomId: room.id,
        targetRevision: job.targetRevision,
      });
      try {
        await this.getDelivery().enqueue({
          recipientId: dispatcher.agentId,
          messageId,
          fingerprint,
          text: prompt,
          activeTurnBehavior: "queue",
          clearPendingPermissions: false,
          unarchive: false,
        });
        this.store.markDispatchJobDelivered(room.id);
      } catch (error) {
        this.logger.warn(
          { err: error, roomId: room.id, dispatcherAgentId: dispatcher.agentId },
          "Failed to enqueue room dispatch analysis",
        );
      }
    }
  }

  private handleAgentManagerEvent(event: AgentManagerEvent): void {
    if (event.type !== "agent_stream") return;
    if (event.event.type === "timeline") {
      const item = event.event.item;
      if (item.type === "user_message") {
        this.matchRoomDelivery(event.agentId, item.text, event.event.turnId);
        return;
      }
      if (item.type === "assistant_message") {
        this.handleAssistantChunk(event.agentId, item.text, event.event.turnId);
      }
      return;
    }
    if (event.event.type === "turn_started") {
      const active = this.activeTurns.get(event.agentId);
      if (active && event.event.turnId) active.turnId = event.event.turnId;
      return;
    }
    if (event.event.type === "turn_completed") {
      this.finishActiveTurn(event.agentId, "done");
      return;
    }
    if (event.event.type === "turn_failed") {
      this.finishActiveTurn(event.agentId, "error", event.event.error);
      return;
    }
    if (event.event.type === "turn_canceled") {
      this.finishActiveTurn(event.agentId, "error", event.event.reason);
    }
  }

  private matchRoomDelivery(agentId: string, text: string, turnId?: string): void {
    const markers = [...text.matchAll(/\[paseo-room-ref ([^\s\]]+) ([^\s\]]+)\]/g)];
    const marker = markers[0];
    if (!marker) return;
    const deliveryId = marker[2]!;
    const key = this.pendingRefKey(agentId, deliveryId);
    const ref = this.pendingDeliveryRefs.get(key);
    if (!ref) return;
    this.pendingDeliveryRefs.delete(key);
    const member = this.store.getMember(ref.roomId, agentId);
    if (!member || member.role === "dispatch") return;
    const previous = this.activeTurns.get(agentId);
    if (previous) {
      this.emitRoomActivity(previous, "done");
      this.clearActiveTurn(agentId, previous);
    }
    const active: ActiveRoomTurn = {
      roomId: ref.roomId,
      agentId,
      handle: member.handle,
      title: member.title,
      deliveryId: ref.deliveryId,
      replyToSeq: ref.replyToSeq,
      ...(turnId ? { turnId } : {}),
      text: "",
      committed: false,
      updatedAt: this.now(),
    };
    this.activeTurns.set(agentId, active);
    this.activeTurnsByRoom.set(
      ref.roomId,
      new Map([...(this.activeTurnsByRoom.get(ref.roomId)?.entries() ?? []), [agentId, active]]),
    );
    this.emitRoomActivity(active, "thinking");
  }

  private handleAssistantChunk(agentId: string, text: string, turnId?: string): void {
    const active = this.activeTurns.get(agentId);
    if (!active || active.committed || !text) return;
    if (active.turnId && turnId && active.turnId !== turnId) return;
    if (!active.turnId && turnId) active.turnId = turnId;
    if (text.startsWith(active.text)) {
      active.text = text;
    } else if (text !== active.text) {
      active.text += text;
    }
    active.updatedAt = this.now();
    this.emitRoomActivity(active, "streaming");
  }

  private finishActiveTurn(agentId: string, phase: "done" | "error", error?: string): void {
    const active = this.activeTurns.get(agentId);
    if (!active) return;
    if (phase === "error") {
      if (!active.committed) this.emitRoomActivity(active, "error", { error });
      this.clearActiveTurn(agentId, active);
      return;
    }
    if (!active.committed && active.text.trim()) {
      active.committed = true;
      void this.postRoomMessage({
        roomId: active.roomId,
        text: active.text.trim(),
        poster: { kind: "agent", agentId },
      })
        .catch((postError) => {
          if (this.activeTurns.get(agentId) !== active) return;
          this.logger.warn(
            { err: postError, roomId: active.roomId, agentId },
            "Failed to auto-post final room reply",
          );
          this.emitRoomActivity(active, "error", {
            error: postError instanceof Error ? postError.message : String(postError),
          });
        })
        .finally(() => this.clearActiveTurn(agentId, active));
      return;
    }
    if (!active.committed) this.emitRoomActivity(active, "done");
    this.clearActiveTurn(agentId, active);
  }

  private emitRoomActivity(
    active: ActiveRoomTurn,
    phase: RoomActivity["phase"],
    extra: { error?: string; messageId?: string } = {},
  ): void {
    const room = this.store.getRoomSummary(active.roomId);
    if (!room) return;
    const activity: RoomActivity = {
      roomId: active.roomId,
      agentId: active.agentId,
      handle: active.handle,
      title: active.title,
      deliveryId: active.deliveryId,
      replyToSeq: active.replyToSeq,
      ...(active.turnId ? { turnId: active.turnId } : {}),
      phase,
      ...(active.text ? { text: active.text } : {}),
      ...(extra.error ? { error: extra.error } : {}),
      ...(extra.messageId ? { messageId: extra.messageId } : {}),
      updatedAt: this.now(),
    };
    this.emit({ type: "room.activity", payload: { roomId: active.roomId, room, activity } });
  }

  private clearActiveTurn(agentId: string, expected?: ActiveRoomTurn): void {
    const active = this.activeTurns.get(agentId);
    if (!active || (expected && active !== expected)) return;
    this.activeTurns.delete(agentId);
    const roomTurns = this.activeTurnsByRoom.get(active.roomId);
    if (!roomTurns) return;
    roomTurns.delete(agentId);
    if (roomTurns.size === 0) this.activeTurnsByRoom.delete(active.roomId);
  }

  private clearActiveTurnsForRoom(roomId: string): void {
    const turns = this.activeTurnsByRoom.get(roomId);
    if (!turns) return;
    for (const agentId of turns.keys()) this.activeTurns.delete(agentId);
    this.activeTurnsByRoom.delete(roomId);
  }

  private listRoomActivities(roomId: string): RoomActivity[] {
    const turns = this.activeTurnsByRoom.get(roomId);
    if (!turns) return [];
    return [...turns.values()]
      .filter((turn) => !turn.committed)
      .map((turn) => {
        const activity: RoomActivity = {
          roomId: turn.roomId,
          agentId: turn.agentId,
          handle: turn.handle,
          title: turn.title,
          deliveryId: turn.deliveryId,
          replyToSeq: turn.replyToSeq,
          phase: turn.text ? "streaming" : "thinking",
          updatedAt: turn.updatedAt,
        };
        if (turn.turnId) activity.turnId = turn.turnId;
        if (turn.text) activity.text = turn.text;
        return activity;
      });
  }

  private pendingRefKey(agentId: string, deliveryId: string): string {
    return `${agentId}\u0000${deliveryId}`;
  }

  private async recoverPendingWithdrawals(): Promise<void> {
    for (const entry of this.store.listPendingWithdrawals()) {
      try {
        await this.getDelivery().withdraw(entry.agentId, entry.deliveryId);
        this.store.clearPendingWithdrawals([entry]);
      } catch (error) {
        this.logger.warn(
          { err: error, ...entry },
          "Failed to recover pending room delivery withdrawal",
        );
      }
    }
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
      messages: promptMessages,
      hasMoreUnread,
      deliveryId: delivery.deliveryId,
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
    this.pendingDeliveryRefs.set(this.pendingRefKey(delivery.agentId, delivery.deliveryId), {
      roomId: room.id,
      agentId: delivery.agentId,
      deliveryId: delivery.deliveryId,
      replyToSeq: delivery.fromSeq,
    });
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
        this.pendingDeliveryRefs.delete(this.pendingRefKey(delivery.agentId, delivery.deliveryId));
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
      this.pendingDeliveryRefs.delete(this.pendingRefKey(delivery.agentId, delivery.deliveryId));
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
    this.pendingDeliveryRefs.delete(this.pendingRefKey(input.agentId, input.deliveryId));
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
  ): Promise<Array<{ agentId: string; deliveryId: string }>> {
    const withdrawn: Array<{ agentId: string; deliveryId: string }> = [];
    for (const pending of deliveries) {
      if (await this.withdrawDelivery(pending.agentId, pending.deliveryId, true)) {
        withdrawn.push(pending);
      }
    }
    return withdrawn;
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
      } else {
        this.pendingDeliveryRefs.delete(this.pendingRefKey(agentId, deliveryId));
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

  private emitMemberChange(
    roomId: string,
    result: {
      members: RoomMember[];
      room: RoomSummary;
      message: RoomMessage | null;
      addedAgentIds?: string[];
      removedAgentIds?: string[];
    },
  ): void {
    this.emit({
      type: "room.members_updated",
      payload: {
        roomId,
        members: result.members,
        room: result.room,
        ...(result.addedAgentIds ? { addedAgentIds: result.addedAgentIds } : {}),
        ...(result.removedAgentIds ? { removedAgentIds: result.removedAgentIds } : {}),
      },
    });
    if (result.message) {
      this.emit({
        type: "room.message",
        payload: { roomId, message: result.message, room: result.room },
      });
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
    ...(detail.description !== undefined ? { description: detail.description } : {}),
    ...(detail.descriptionUpdatedAt !== undefined
      ? { descriptionUpdatedAt: detail.descriptionUpdatedAt }
      : {}),
    ...(detail.descriptionUpdatedBy !== undefined
      ? { descriptionUpdatedBy: detail.descriptionUpdatedBy }
      : {}),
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

function resolveRoomTargetAgentIds(
  members: readonly RoomMemberRecord[],
  poster: RoomPoster,
  mentions: ParsedRoomMentions,
): string[] {
  const dispatchAgentIds = new Set(
    members.filter((member) => member.role === "dispatch").map((member) => member.agentId),
  );
  const targets = new Set(mentions.memberAgentIds);
  if (mentions.all) {
    for (const member of members) {
      if (!dispatchAgentIds.has(member.agentId)) targets.add(member.agentId);
    }
  }
  if (poster.kind === "human") {
    return mentions.explicit
      ? [...targets]
      : members
          .filter((member) => !dispatchAgentIds.has(member.agentId))
          .map((member) => member.agentId);
  }
  targets.delete(poster.agentId);
  return [...targets];
}

function formatRoomDeliveryPrompt(input: {
  room: {
    id: string;
    name: string;
    purpose: string | null;
    description: string | null;
  };
  messages: RoomMessage[];
  hasMoreUnread: boolean;
  deliveryId: string;
}): string {
  const firstSeq = input.messages[0]?.seq;
  const lastSeq = input.messages.at(-1)?.seq;
  const lines: string[] = [
    `[paseo-room-ref ${input.room.id} ${input.deliveryId}]`,
    `Room "${input.room.name}" (${input.room.id})` +
      (firstSeq !== undefined && lastSeq !== undefined ? ` · #${firstSeq}-${lastSeq}` : ""),
  ];
  const description = input.room.description ?? input.room.purpose;
  if (description) {
    lines.push(`Room description: ${truncatePromptText(description, 300)}`);
  }
  lines.push("");
  for (const message of input.messages) {
    const truncated = message.text.length > 2000;
    lines.push(
      `[#${message.seq}] ${formatMessageAuthor(message)}: ${truncatePromptText(message.text, 2000)}` +
        (truncated ? " (truncated; use room_read for the full message)" : ""),
    );
  }
  if (input.hasMoreUnread) {
    lines.push("", "More unread remain; use room_read for the next batch.");
  }
  lines.push(
    "",
    `Reply with room_post(roomId="${input.room.id}"). Mention only members who need to act.`,
  );
  return lines.join("\n");
}

function formatRoomDispatchPrompt(input: {
  room: RoomRecord;
  addedMembers: ReadonlyArray<{ agentId: string; handle: string; title: string }>;
}): string {
  const lines: string[] = [
    `[paseo-room-dispatch ${input.room.id}]`,
    `Room "${input.room.name}" (${input.room.id})`,
    "",
    "Current description:",
    truncatePromptText(input.room.description ?? "(empty)", 1200),
    "",
    "Newly added sessions:",
    ...input.addedMembers.map(
      (member) => `- @${member.handle} · ${member.title} · agentId=${member.agentId}`,
    ),
    "",
    "Use list_agents and get_agent_activity for these agents. Before writing, call room_read " +
      `(roomId="${input.room.id}") to inspect the latest description and revision, preserving ` +
      "valid human-written content. Then call room_update_description with " +
      `roomId="${input.room.id}", expectedRevision from that read, and a concise description of ` +
      "what each session is working on and how they relate. Do not post a room message.",
  ];
  return lines.join("\n");
}

function truncatePromptText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 3)}...`;
}

function formatMessageAuthor(message: RoomMessage): string {
  switch (message.author.kind) {
    case "human":
      return "Human";
    case "system":
      return "System";
    case "agent":
      return `@${message.author.handle}`;
  }
}
