import { describe, expect, it, vi } from "vitest";
import {
  canCleanupDeletedOrganizedAgents,
  ghostCleanupCandidates,
  probeGhostSessionIds,
} from "./session-organization-cleanup";

describe("session organization ghost cleanup", () => {
  it("only runs after authority is loaded, the host is connected, and the record is readable", () => {
    const ready = {
      supported: true,
      repairRequired: false,
      hasHydratedAgents: true,
      connected: true,
    };
    expect(canCleanupDeletedOrganizedAgents(ready)).toBe(true);
    expect(canCleanupDeletedOrganizedAgents({ ...ready, hasHydratedAgents: false })).toBe(false);
    expect(canCleanupDeletedOrganizedAgents({ ...ready, connected: false })).toBe(false);
    expect(canCleanupDeletedOrganizedAgents({ ...ready, repairRequired: true })).toBe(false);
    expect(canCleanupDeletedOrganizedAgents({ ...ready, supported: false })).toBe(false);
  });

  it("skips ids present in the hydrated directory or already confirmed on the host", () => {
    const state = {
      groups: [{ id: "g", name: "Group", members: ["known", "confirmed", "ghost"] }],
      pinned: ["agent:pinned-ghost", "agent:known"],
    };
    expect(
      ghostCleanupCandidates({
        state,
        knownAgentIds: new Set(["known"]),
        confirmedExistingIds: new Set(["confirmed"]),
      }),
    ).toEqual(["ghost", "pinned-ghost"]);
  });

  it("removes only ids the host confirms are gone and keeps transient failures", async () => {
    const fetchAgent = vi.fn(async (id: string) => {
      if (id === "gone") return null;
      if (id === "archived") return { agent: { id, archivedAt: "2026-12-01T00:00:00.000Z" } };
      throw new Error("temporary failure");
    });
    await expect(
      probeGhostSessionIds({
        candidateIds: ["gone", "archived", "transient"],
        fetchAgent,
      }),
    ).resolves.toEqual({
      deleted: ["gone"],
      existing: ["archived"],
      failed: ["transient"],
    });
  });
});
