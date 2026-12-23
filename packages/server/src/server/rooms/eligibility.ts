import { isDelegatedAgent } from "@getpaseo/protocol/agent-labels";
import type { ManagedAgent } from "../agent/agent-manager.js";
import { resolveAgentTitle } from "../agent/agent-projections.js";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import type { RoomErrorCode } from "./errors.js";

export type RoomAgentEligibility =
  | { eligible: true; agentId: string; title: string }
  | { eligible: false; agentId: string; code: RoomErrorCode; message: string };

/**
 * Rooms only accept top-level, active public agents. Existing members are re-evaluated before
 * delivery so a stale membership never wakes an archived, internal, background, or child agent.
 */
export function evaluateRoomAgentEligibility(input: {
  agentId: string;
  stored: StoredAgentRecord | null;
  live: ManagedAgent | null;
}): RoomAgentEligibility {
  const { agentId, stored, live } = input;
  if (!stored && !live) {
    return {
      eligible: false,
      agentId,
      code: "agent_not_found",
      message: `Agent not found: ${agentId}`,
    };
  }
  if (stored?.internal === true || live?.internal === true) {
    return {
      eligible: false,
      agentId,
      code: "agent_internal",
      message: `Internal agents cannot join rooms: ${agentId}`,
    };
  }
  if (stored?.archivedAt) {
    return {
      eligible: false,
      agentId,
      code: "agent_archived",
      message: `Archived agents cannot join rooms: ${agentId}`,
    };
  }
  if (stored?.background === true || live?.background === true) {
    return {
      eligible: false,
      agentId,
      code: "agent_background",
      message: `Background agents cannot join rooms: ${agentId}`,
    };
  }
  if ((stored !== null && isDelegatedAgent(stored)) || (live !== null && isDelegatedAgent(live))) {
    return {
      eligible: false,
      agentId,
      code: "agent_delegated",
      message: `Delegated agents cannot join rooms: ${agentId}`,
    };
  }
  return {
    eligible: true,
    agentId,
    title: resolveAgentTitle(stored, live)?.trim() || agentId,
  };
}
