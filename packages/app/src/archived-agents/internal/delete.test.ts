import { describe, expect, it, vi } from "vitest";
import { SESSION_ORGANIZATION_KEY } from "@/workspace-tabs/session-organization";
import {
  deleteArchivedAgentOrConfirmGone,
  removeDeletedMembership,
  type ArchivedAgentDeleteClient,
} from "./delete";
import type { ArchivedAgentDeleteTarget } from "./delete";

const WORKSPACE_ID = "ws-1";

function target(): ArchivedAgentDeleteTarget {
  return {
    id: "agent-1",
    name: "Agent",
    serverId: "host-1",
    workspaceId: WORKSPACE_ID,
    archivedAt: "2026-12-01T00:00:00.000Z",
  };
}

function organization(members: string[], pinned: string[]) {
  return {
    groups: [{ id: "g1", name: "Group", members }],
    pinned,
  };
}

function client(input: {
  metadata?: unknown;
  entries?: string[];
  setWorkspaceMetadata?: (
    workspaceId: string,
    patch: Record<string, unknown>,
    requestId: string | undefined,
    expected: Record<string, unknown>,
  ) => Promise<unknown>;
}): {
  client: ArchivedAgentDeleteClient;
  setMetadata: ReturnType<typeof vi.fn>;
} {
  const setMetadata = vi.fn(
    input.setWorkspaceMetadata ??
      (async () => ({ [SESSION_ORGANIZATION_KEY]: organization(["keep"], ["group:g1"]) })),
  );
  return {
    setMetadata,
    client: {
      fetchWorkspace: async () => ({
        metadata:
          input.metadata === undefined ? {} : { [SESSION_ORGANIZATION_KEY]: input.metadata },
      }),
      setWorkspaceMetadata: setMetadata,
      fetchAgents: async () => ({
        entries: (input.entries ?? ["keep"]).map((id) => ({ agent: { id } })),
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      }),
      deleteAgent: async () => undefined,
      fetchAgent: async () => null,
    } as unknown as ArchivedAgentDeleteClient,
  };
}

describe("deleteArchivedAgentOrConfirmGone", () => {
  it("reports success when the agent was already deleted by another client", async () => {
    const fetchAgent = vi.fn(async () => null);
    const result = deleteArchivedAgentOrConfirmGone(
      {
        deleteAgent: async () => {
          throw new Error("Agent is no longer archived in this workspace");
        },
        fetchAgent,
      } as unknown as ArchivedAgentDeleteClient,
      WORKSPACE_ID,
      target(),
    );

    await expect(result).resolves.toBeUndefined();
    expect(fetchAgent).toHaveBeenCalledWith("agent-1");
  });

  it("keeps the original failure when the agent still exists", async () => {
    await expect(
      deleteArchivedAgentOrConfirmGone(
        {
          deleteAgent: async () => {
            throw new Error("delete failed");
          },
          fetchAgent: async () => ({ agent: { id: "agent-1" } }),
        } as unknown as ArchivedAgentDeleteClient,
        WORKSPACE_ID,
        target(),
      ),
    ).rejects.toThrow("delete failed");
  });
});

describe("removeDeletedMembership", () => {
  it("removes deleted and externally missing ghost members idempotently", async () => {
    const { client: fake, setMetadata } = client({
      metadata: organization(
        ["keep", "agent-1", "ghost"],
        ["agent:agent-1", "agent:ghost", "group:g1"],
      ),
    });

    await removeDeletedMembership(fake, WORKSPACE_ID, ["agent-1"], { scanForGhosts: true });

    expect(setMetadata).toHaveBeenCalledWith(
      WORKSPACE_ID,
      {
        [SESSION_ORGANIZATION_KEY]: organization(["keep"], ["group:g1"]),
      },
      undefined,
      expect.objectContaining({
        [SESSION_ORGANIZATION_KEY]: organization(
          ["keep", "agent-1", "ghost"],
          ["agent:agent-1", "agent:ghost", "group:g1"],
        ),
      }),
    );

    const { client: alreadyClean, setMetadata: secondSet } = client({
      metadata: organization(["keep"], ["group:g1"]),
    });
    await removeDeletedMembership(alreadyClean, WORKSPACE_ID, ["agent-1"], {
      scanForGhosts: true,
    });
    expect(secondSet).not.toHaveBeenCalled();
  });

  it("retries after an expected-metadata conflict", async () => {
    let calls = 0;
    const { client: fake, setMetadata } = client({
      metadata: organization(["keep", "agent-1"], []),
      setWorkspaceMetadata: async () => {
        calls += 1;
        if (calls === 1) throw new Error("workspace metadata changed");
        return {};
      },
    });

    await removeDeletedMembership(fake, WORKSPACE_ID, ["agent-1"]);
    expect(setMetadata).toHaveBeenCalledTimes(2);
  });

  it("does not remove unrelated ghost IDs when authoritative scanning is unavailable", async () => {
    const { client: fake, setMetadata } = client({
      metadata: organization(["keep", "agent-1", "ghost"], ["agent:ghost"]),
    });

    await removeDeletedMembership(fake, WORKSPACE_ID, ["agent-1"]);
    expect(setMetadata).toHaveBeenCalledWith(
      WORKSPACE_ID,
      {
        [SESSION_ORGANIZATION_KEY]: organization(["keep", "ghost"], ["agent:ghost"]),
      },
      undefined,
      expect.anything(),
    );
  });
});
