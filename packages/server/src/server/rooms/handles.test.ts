import { describe, expect, test } from "vitest";
import { generateRoomHandle, normalizeRoomHandleKey } from "./handles.js";

describe("room handles", () => {
  test("keeps Unicode titles stable and readable", () => {
    expect(generateRoomHandle({ title: "实现工程师", agentId: "a1", existingHandles: [] })).toBe(
      "实现工程师",
    );
    expect(generateRoomHandle({ title: "API 排障", agentId: "a2", existingHandles: [] })).toBe(
      "api-排障",
    );
    expect(generateRoomHandle({ title: "Café Builder", agentId: "a3", existingHandles: [] })).toBe(
      "café-builder",
    );
  });

  test("avoids reserved handles and suffixes collisions without a member cap", () => {
    const existing: string[] = [];
    expect(generateRoomHandle({ title: "human", agentId: "a1", existingHandles: existing })).toBe(
      "human-2",
    );
    existing.push("human-2");
    expect(generateRoomHandle({ title: "system", agentId: "a2", existingHandles: existing })).toBe(
      "system-2",
    );
    existing.push("system-2", "agent", "agent-2");
    expect(generateRoomHandle({ title: "!!!", agentId: "agent", existingHandles: existing })).toBe(
      "agent-3",
    );
  });

  test("matches handles case-insensitively after Unicode compatibility normalization", () => {
    expect(normalizeRoomHandleKey("ＡＰＩ-排障")).toBe("api-排障");
  });
});
