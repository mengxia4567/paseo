import { describe, expect, test } from "vitest";

import { DeleteAgentRequestMessageSchema, ServerInfoStatusPayloadSchema } from "./messages.js";

describe("delete_agent_request expectedArchive", () => {
  test("keeps expectedArchive optional for older clients", () => {
    expect(
      DeleteAgentRequestMessageSchema.parse({
        type: "delete_agent_request",
        agentId: "agent-1",
        requestId: "req-1",
      }).expectedArchive,
    ).toBeUndefined();
  });

  test("parses the archive snapshot a guarded delete expects", () => {
    expect(
      DeleteAgentRequestMessageSchema.parse({
        type: "delete_agent_request",
        agentId: "agent-1",
        requestId: "req-1",
        expectedArchive: {
          workspaceId: "workspace-1",
          archivedAt: "2026-12-09T08:00:00.000Z",
        },
      }).expectedArchive,
    ).toEqual({
      workspaceId: "workspace-1",
      archivedAt: "2026-12-09T08:00:00.000Z",
    });
  });

  test("keeps server_info.features.archivedAgentDeletion optional", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {},
      }).features?.archivedAgentDeletion,
    ).toBeUndefined();

    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: { archivedAgentDeletion: true },
      }).features?.archivedAgentDeletion,
    ).toBe(true);
  });
});
