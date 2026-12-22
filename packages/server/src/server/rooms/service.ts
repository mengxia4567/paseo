import { randomUUID } from "node:crypto";
import type { RoomDetail, RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type { Logger } from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import { resolveAgentTitle } from "../agent/agent-projections.js";
import {
  toQueuedSenderFromIdentity,
  type AgentMessageDelivery,
  type PromptCallerIdentity,
} from "../agent/agent-messages/index.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { DaemonDatabase } from "../database/index.js";
import { RoomError } from "./errors.js";
import { createSqliteRoomStore } from "./internal/sqlite-store.js";
import { parseRoomMentions } from "./mentions.js";
import type { RoomStore } from "./store.js";
import type { RoomDeliveryProvenance, RoomEvent, RoomPoster, RoomUnreadBatch } from "./types.js";

export interface RoomServiceOptions {
  store: RoomStore;
  agentManager: Pick<AgentManager, "getAgent">;
  agentStorage: Pick<AgentStorage, "get">;
  delivery: () => Pick<AgentMessageDelivery, "enqueue" | "withdraw">;
  logger: Logger;
  now?: () => string;
  createRoomId?: () => string;
  createMessageId?: () => string;
}

export interface CreateRoomServiceOptions extends Omit<RoomServiceOptions, "store"> {
  database: DaemonDatabase;
}

interface RoomActor {
  readonly agentId: string;
  readonly title: string;
}

export class RoomService {
  private readonly store: RoomStore;
  private readonly agentManager: RoomServiceOptions["agentManager"];
  private readonly agentStorage: RoomServiceOptions["agentStorage"];
  private readonly getDelivery: RoomServiceOptions["delivery"];
  private readonly logger: Logger;
  private readonly now: () => string;
  private readonly createRoomId: () => string;
  private readonly createMessageId: () => string;
  private readonly listeners = new Set<(event: RoomEvent) => void>();
  private readonly deliveryLanes = new Map<string, Promise<void>>();
  private readonly deliveryAttempts = new Map<string, number>();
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

  async createRoom(input: {
    name: string;
    purpose?: string | null;
    memberAgentIds?: readonly string[];
  }): Promise<RoomDetail> {
    const name = input.name.trim();
    if (!name) throw new RoomError("invalid_input", "Room name cannot be empty");
    const purpose = input.purpose?.trim() ? input.purpose.trim() : null;
    const uniqueAgentIds = [...new Set(input.memberAgentIds ?? [])];
    const actors = await Promise.all(uniqueAgentIds.map((agentId) => this.resolveAgent(agentId)));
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
      await this.resolveAgent(posterAgentId);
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
      targetAgentIds =
        mentionedAgentIds.size > 0
          ? [...mentionedAgentIds]
          : members.map((member) => member.agentId);
    } else {
      targetAgentIds = [...mentionedAgentIds];
    }

    const posted = this.store.postRoomMessage({
      roomId: input.roomId,
      messageId: this.createMessageId(),
      text: input.text,
      author,
      ...(input.clientMessageId !== undefined ? { clientMessageId: input.clientMessageId } : {}),
      humanMentioned: mentions.human,
      targetAgentIds,
      createdAt: this.now(),
    });
    if (!posted) {
      throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    }
    if (!posted.created) {
      return { message: posted.message, room: posted.room };
    }

    this.emit({
      type: "room.message",
      payload: { roomId: input.roomId, message: posted.message, room: posted.room },
    });
    if (mentions.human) {
      this.emit({
        type: "room.mention",
        payload: { roomId: input.roomId, room: posted.room, message: posted.message },
      });
    }
    if (posted.room.paused === "none" && targetAgentIds.length > 0) {
      const identity = input.poster.kind === "human" ? input.poster.identity : undefined;
      await Promise.allSettled(
        targetAgentIds.map((agentId) =>
          this.deliverMember(input.roomId, agentId, { identity }).catch((error) =>
            this.logger.warn(
              { err: error, roomId: input.roomId, agentId },
              "Failed to schedule room delivery",
            ),
          ),
        ),
      );
    }
    return { message: posted.message, room: posted.room };
  }

  async addMember(input: { roomId: string; agentId: string }): Promise<RoomSummary> {
    if (this.store.listMembers(input.roomId) === null) {
      throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    }
    const actor = await this.resolveAgent(input.agentId);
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
  }

  async removeMember(input: { roomId: string; agentId: string }): Promise<RoomSummary> {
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
  }

  async setPaused(input: {
    roomId: string;
    paused: boolean;
    identity?: PromptCallerIdentity;
  }): Promise<RoomSummary> {
    const result = this.store.setPaused({
      roomId: input.roomId,
      paused: input.paused,
      messageId: this.createMessageId(),
      createdAt: this.now(),
    });
    if (!result) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    if (!result.changed) return result.room;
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
    if (!input.paused && result.wasPaused) {
      const members = this.store.markUnreadMembersForWake(input.roomId);
      await Promise.allSettled(
        members.map((agentId) =>
          this.deliverMember(input.roomId, agentId, { identity: input.identity }).catch((error) =>
            this.logger.warn(
              { err: error, roomId: input.roomId, agentId },
              "Failed to deliver room messages after resume",
            ),
          ),
        ),
      );
    }
    return result.room;
  }

  markSeen(input: { roomId: string; seq?: number }): RoomSummary {
    const room = this.store.markSeen(input);
    if (!room) throw new RoomError("room_not_found", `Room not found: ${input.roomId}`);
    this.emit({ type: "room.updated", payload: { room } });
    return room;
  }

  async deleteRoom(roomId: string): Promise<string> {
    const result = this.store.deleteRoom(roomId);
    if (!result) throw new RoomError("room_not_found", `Room not found: ${roomId}`);
    await this.withdrawPendingDeliveries(result.pendingDeliveries);
    this.emit({ type: "room.deleted", payload: { roomId } });
    return roomId;
  }

  async readRoomAsAgent(input: {
    roomId: string;
    agentId: string;
    beforeSeq?: number;
    limit?: number;
  }): Promise<RoomDetail> {
    if (!this.store.getMember(input.roomId, input.agentId)) {
      throw new RoomError(
        "not_member",
        `Agent ${input.agentId} is not a member of room ${input.roomId}`,
      );
    }
    const detail = this.inspectRoom(input);
    const highestReturnedSeq = detail.messages.reduce(
      (highest, message) => Math.max(highest, message.seq),
      0,
    );
    if (highestReturnedSeq > 0) {
      this.store.markMemberRead({
        roomId: input.roomId,
        agentId: input.agentId,
        seq: highestReturnedSeq,
      });
    }
    return detail;
  }

  async removeAgent(agentId: string): Promise<void> {
    const removals = this.store.removeAgentEverywhere({
      agentId,
      createdAt: this.now(),
      createMessageId: this.createMessageId,
    });
    if (removals.length === 0) return;
    for (const removal of removals) {
      await this.withdrawPendingDeliveries(
        removal.pendingDeliveries.map((deliveryId) => ({ agentId, deliveryId })),
      );
      this.emit({
        type: "room.members_updated",
        payload: {
          roomId: removal.roomId,
          members: removal.members,
          room: removal.room,
        },
      });
      this.emit({
        type: "room.message",
        payload: {
          roomId: removal.roomId,
          message: removal.message,
          room: removal.room,
        },
      });
    }
  }

  async start(): Promise<void> {
    const retryable = this.store.listRetryableDeliveries();
    await Promise.allSettled(
      retryable.map((delivery) =>
        this.deliverMember(delivery.roomId, delivery.agentId, { retryPending: true }).catch(
          (error) =>
            this.logger.warn(
              { err: error, roomId: delivery.roomId, agentId: delivery.agentId },
              "Failed to restore room delivery",
            ),
        ),
      ),
    );
  }

  async handleDeliveryDelivered(fingerprint: string): Promise<void> {
    const parsed = parseRoomDeliveryFingerprint(fingerprint);
    if (!parsed) return;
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

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.deliveryLanes.values());
    this.listeners.clear();
    this.deliveryAttempts.clear();
  }

  private async resolveAgent(agentId: string): Promise<RoomActor> {
    const stored = await this.agentStorage.get(agentId);
    const live = this.agentManager.getAgent(agentId);
    if (!stored && !live) {
      throw new RoomError("agent_not_found", `Agent not found: ${agentId}`);
    }
    if (stored?.internal === true || live?.internal === true) {
      throw new RoomError("agent_internal", `Internal agents cannot join rooms: ${agentId}`);
    }
    if (stored?.archivedAt) {
      throw new RoomError("agent_archived", `Archived agents cannot join rooms: ${agentId}`);
    }
    return {
      agentId,
      title: resolveAgentTitle(stored, live)?.trim() || agentId,
    };
  }

  private deliverMember(
    roomId: string,
    agentId: string,
    options: { identity?: PromptCallerIdentity; retryPending?: boolean } = {},
  ): Promise<void> {
    if (this.closed) return Promise.resolve();
    const key = `${roomId}\u0000${agentId}`;
    const previous = this.deliveryLanes.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.deliverMemberNow(roomId, agentId, options));
    this.deliveryLanes.set(key, next);
    const cleanup = () => {
      if (this.deliveryLanes.get(key) === next) this.deliveryLanes.delete(key);
    };
    void next.then(cleanup, cleanup);
    return next;
  }

  private async deliverMemberNow(
    roomId: string,
    agentId: string,
    options: { identity?: PromptCallerIdentity; retryPending?: boolean },
  ): Promise<void> {
    const room = this.store.getRoom(roomId);
    if (!room || room.paused === "manual") return;
    const member = this.store.getMember(roomId, agentId);
    if (!member) return;
    try {
      await this.resolveAgent(agentId);
    } catch {
      await this.removeAgent(agentId).catch((error) =>
        this.logger.warn({ err: error, agentId }, "Failed to remove invalid room member"),
      );
      return;
    }

    const unread = this.store.listUnreadMessages(roomId, agentId);
    if (!unread || unread.messages.length === 0) return;

    let delivery = this.store.getOpenDelivery(roomId, agentId);
    if (delivery?.status === "pending") {
      if (!options.retryPending) return;
    } else {
      const first = unread.messages[0]!;
      const last = unread.messages[unread.messages.length - 1]!;
      const deliveryId = roomDeliveryId(roomId, agentId, first.seq);
      delivery = this.store.saveDelivery({
        roomId,
        agentId,
        deliveryId,
        fromSeq: first.seq,
        throughSeq: last.seq,
        provenance: this.resolveProvenance(unread, last.seq, options.identity),
        createdAt: this.now(),
      });
    }

    const throughSeq = delivery.throughSeq;
    const messages = unread.messages.filter((message) => message.seq <= throughSeq);
    if (messages.length === 0) {
      const completed = this.store.markDeliveryDelivered({
        roomId,
        agentId,
        deliveryId: delivery.deliveryId,
        updatedAt: this.now(),
      });
      if (completed.memberPresent && !completed.roomPaused && completed.hasMoreWakes) {
        void this.deliverMember(roomId, agentId).catch(() => undefined);
      }
      return;
    }

    const prompt = formatRoomDeliveryPrompt({
      room,
      members: this.store.listMembers(roomId) ?? [],
      messages,
    });
    const fingerprint = roomDeliveryFingerprint({
      roomId,
      agentId,
      deliveryId: delivery.deliveryId,
      throughSeq,
    });
    const deliveryId = delivery.deliveryId;
    const attempt = this.beginDeliveryAttempt(deliveryId);
    try {
      const receipt = await this.getDelivery().enqueue({
        recipientId: agentId,
        messageId: deliveryId,
        fingerprint,
        text: prompt,
        ...(delivery.provenance.source ? { source: delivery.provenance.source } : {}),
        ...(delivery.provenance.author ? { author: delivery.provenance.author } : {}),
        activeTurnBehavior: "queue",
        clearPendingPermissions: false,
      });
      void receipt.dispatched.catch((error) => {
        this.failDeliveryAttempt({
          roomId,
          agentId,
          deliveryId,
          attempt,
          error,
        });
      });
    } catch (error) {
      this.failDeliveryAttempt({ roomId, agentId, deliveryId, attempt, error });
      this.logger.warn(
        { err: error, roomId, agentId, deliveryId },
        "Room message delivery failed; messages remain stored",
      );
    }
  }

  private beginDeliveryAttempt(deliveryId: string): number {
    const attempt = (this.deliveryAttempts.get(deliveryId) ?? 0) + 1;
    this.deliveryAttempts.set(deliveryId, attempt);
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
    });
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
    const trigger = wakeMessage ?? unread.messages.at(-1) ?? null;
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
    if (deliveries.length === 0) return;
    let delivery: Pick<AgentMessageDelivery, "enqueue" | "withdraw">;
    try {
      delivery = this.getDelivery();
    } catch (error) {
      this.logger.warn({ err: error }, "Room delivery adapter is unavailable during cleanup");
      return;
    }
    for (const pending of deliveries) {
      try {
        this.deliveryAttempts.delete(pending.deliveryId);
        await delivery.withdraw(pending.agentId, pending.deliveryId);
      } catch (error) {
        this.logger.warn(
          { err: error, agentId: pending.agentId, deliveryId: pending.deliveryId },
          "Failed to withdraw pending room delivery",
        );
      }
    }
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
