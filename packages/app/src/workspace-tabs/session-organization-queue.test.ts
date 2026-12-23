import { describe, expect, it, vi } from "vitest";
import type { SessionOrganization } from "./session-organization";
import {
  SessionOrganizationQueue,
  type SessionOrganizationQueueClient,
} from "./session-organization-queue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeQueue(initialRaw: unknown, overrides: Partial<SessionOrganizationQueueClient> = {}) {
  let raw = initialRaw;
  const writes: Array<{ target: SessionOrganization; expected: unknown }> = [];
  const client: SessionOrganizationQueueClient = {
    readRaw: () => raw,
    fetchRaw: vi.fn(async () => raw),
    write: vi.fn(async (target, expected) => {
      writes.push({ target, expected });
      raw = target;
      return target;
    }),
    ...overrides,
  };
  return { queue: new SessionOrganizationQueue(client), client, writes };
}

function renameBuildsAndPinNew(state: SessionOrganization): SessionOrganization {
  return {
    ...state,
    groups: state.groups.map((group) =>
      group.id === "g1" ? { ...group, name: "Reviews" } : group,
    ),
    pinned: [...state.pinned, "agent:new"],
  };
}

describe("session organization save queue", () => {
  it("keeps both of two rapid edits and coalesces edits queued during a write", async () => {
    const firstWrite = deferred<SessionOrganization>();
    const { queue, writes, client } = makeQueue(
      { groups: [], pinned: ["agent:a"], extra: "keep" },
      {
        write: vi.fn(async (target, expected) => {
          writes.push({ target, expected });
          if (writes.length === 1) {
            await firstWrite.promise;
          }
          return target;
        }) as SessionOrganizationQueueClient["write"],
      },
    );
    queue.observeRaw({ groups: [], pinned: ["agent:a"], extra: "keep" });

    const one = queue.enqueue((state) => ({ ...state, pinned: [...state.pinned, "agent:b"] }));
    const two = queue.enqueue((state) => ({ ...state, pinned: [...state.pinned, "agent:c"] }));
    expect(queue.getSnapshot()).toMatchObject({
      pending: true,
      state: { pinned: ["agent:a", "agent:b", "agent:c"], extra: "keep" },
    });

    firstWrite.resolve({ groups: [], pinned: ["agent:a", "agent:b"], extra: "keep" });
    await expect(Promise.all([one, two])).resolves.toEqual([true, true]);
    expect(writes.map(({ target }) => target.pinned)).toEqual([
      ["agent:a", "agent:b"],
      ["agent:a", "agent:b", "agent:c"],
    ]);
    expect(writes.every(({ target }) => target.extra === "keep")).toBe(true);
    expect(client.fetchRaw).not.toHaveBeenCalled();
  });

  it("replays pending reducers on fresh metadata after a CAS conflict", async () => {
    const initialRaw = {
      groups: [{ id: "g1", name: "Builds", members: ["a"], color: "amber" }],
      pinned: [] as string[],
      owner: "device-1",
    };
    const freshRaw = {
      groups: [
        { id: "g1", name: "Builds", members: ["a"], color: "amber" },
        { id: "external", name: "Other device", members: ["x"], color: "blue" },
      ],
      pinned: ["agent:other"],
      owner: "device-2",
    };
    let conflict = true;
    const { queue, writes, client } = makeQueue(initialRaw, {
      fetchRaw: vi.fn(async () => freshRaw),
      write: vi.fn(async (target, expected) => {
        writes.push({ target, expected });
        if (conflict) {
          conflict = false;
          throw new Error("Workspace metadata changed. Retry with the current workspace state.");
        }
        return target;
      }) as SessionOrganizationQueueClient["write"],
    });
    queue.observeRaw(initialRaw);

    const saved = await queue.enqueue(renameBuildsAndPinNew);

    expect(saved).toBe(true);
    expect(client.fetchRaw).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(2);
    expect(writes[0]?.expected).toBe(initialRaw);
    expect(writes[1]?.expected).toBe(freshRaw);
    expect(writes[1]?.target).toEqual({
      groups: [
        { id: "g1", name: "Reviews", members: ["a"], color: "amber" },
        { id: "external", name: "Other device", members: ["x"], color: "blue" },
      ],
      pinned: ["agent:other", "agent:new"],
      owner: "device-2",
    });
  });

  it("keeps snapshot updates on fresh metadata from clobbering untouched external fields", async () => {
    const initialRaw = {
      groups: [{ id: "g1", name: "Builds", members: ["a"] }],
      pinned: ["agent:a"],
    };
    const freshRaw = {
      groups: [
        { id: "g1", name: "Builds", members: ["a"] },
        { id: "external", name: "Other device", members: ["x"] },
      ],
      pinned: ["agent:a", "agent:other"],
    };
    let conflict = true;
    const { queue, writes } = makeQueue(initialRaw, {
      fetchRaw: vi.fn(async () => freshRaw),
      write: vi.fn(async (target, expected) => {
        writes.push({ target, expected });
        if (conflict) {
          conflict = false;
          throw new Error("Workspace metadata changed. Retry with the current workspace state.");
        }
        return target;
      }) as SessionOrganizationQueueClient["write"],
    });
    queue.observeRaw(initialRaw);

    await queue.enqueue({ ...initialRaw, pinned: ["agent:b", "agent:a"] });

    expect(writes[1]?.target).toEqual({
      groups: freshRaw.groups,
      pinned: ["agent:b", "agent:a"],
    });
  });

  it("replays a snapshot group edit without dropping a group added by another client", async () => {
    const initialRaw = {
      groups: [{ id: "g1", name: "Builds", members: ["a"] }],
      pinned: [] as string[],
    };
    const freshRaw = {
      groups: [
        { id: "g1", name: "Builds", members: ["a"] },
        { id: "external", name: "Other device", members: ["x"] },
      ],
      pinned: ["agent:x"],
    };
    let conflict = true;
    const { queue, writes } = makeQueue(initialRaw, {
      fetchRaw: vi.fn(async () => freshRaw),
      write: vi.fn(async (target, expected) => {
        writes.push({ target, expected });
        if (conflict) {
          conflict = false;
          throw new Error("Workspace metadata changed. Retry with the current workspace state.");
        }
        return target;
      }) as SessionOrganizationQueueClient["write"],
    });
    queue.observeRaw(initialRaw);

    await queue.enqueue({
      ...initialRaw,
      groups: [{ id: "g1", name: "Reviews", members: ["a"] }],
    });

    expect(writes[1]?.target).toEqual({
      groups: [
        { id: "g1", name: "Reviews", members: ["a"] },
        { id: "external", name: "Other device", members: ["x"] },
      ],
      pinned: ["agent:x"],
    });
  });

  it("enters read-only repair state and refuses to write over corrupt metadata", async () => {
    const corrupt = { groups: {}, pinned: [] };
    const { queue, client } = makeQueue(corrupt);

    queue.observeRaw(corrupt);
    expect(queue.getSnapshot().repairRequired).toBe(true);
    await expect(queue.enqueue((state) => ({ ...state, pinned: ["agent:a"] }))).resolves.toBe(
      false,
    );
    expect(client.write).not.toHaveBeenCalled();
  });

  it("keeps the written state until the store catches up and ignores stale raw values", async () => {
    const initialRaw = { groups: [], pinned: ["agent:a"] };
    const { queue } = makeQueue(initialRaw);
    queue.observeRaw(initialRaw);
    const target = { groups: [], pinned: ["agent:a", "agent:b"] };

    void queue.enqueue(() => target);
    await vi.waitFor(() => expect(queue.getSnapshot().pending).toBe(false));
    expect(queue.getSnapshot().state).toEqual(target);
    queue.observeRaw(initialRaw);
    expect(queue.getSnapshot().state).toEqual(target);
    queue.observeRaw(target);
    expect(queue.getSnapshot().state).toBe(null);
  });

  it("catches up a raw change that arrived while a write was in flight", async () => {
    const initial = { groups: [], pinned: ["agent:a"] };
    const external = { groups: [], pinned: ["agent:external"] };
    const writeStarted = deferred<void>();
    const releaseWrite = deferred<void>();
    let raw: unknown = initial;
    const queue = new SessionOrganizationQueue({
      readRaw: () => raw,
      fetchRaw: async () => raw,
      write: async (target) => {
        raw = target;
        writeStarted.resolve(undefined);
        await releaseWrite.promise;
        raw = external;
        return target;
      },
    });
    queue.observeRaw(initial);

    const saving = queue.enqueue((state) => ({ ...state, pinned: ["agent:b"] }));
    await writeStarted.promise;
    queue.observeRaw(external);
    releaseWrite.resolve(undefined);
    await saving;

    await vi.waitFor(() => expect(queue.getSnapshot().pending).toBe(false));
    // Null optimistic state means the reducer queue has accepted the store's external raw value
    // instead of leaving the local optimistic snapshot on screen.
    expect(queue.getSnapshot().state).toBeNull();
  });
});
