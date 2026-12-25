import AsyncStorage from "@react-native-async-storage/async-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DevWorkflowState } from "./dev-workflow";
import {
  forgetWorkflow,
  readRememberedWorkflow,
  readWorkflowCollapsed,
  rememberWorkflow,
  rememberWorkflowCollapsed,
} from "./dev-workflow-memory";

vi.mock("@react-native-async-storage/async-storage", () => {
  const storage = new Map<string, string>();
  return {
    default: {
      getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        storage.set(key, value);
      }),
      removeItem: vi.fn(async (key: string) => {
        storage.delete(key);
      }),
    },
  };
});

const workflowKey = "@paseo:dev-workflow:server:agent";
const collapsedKey = "@paseo:dev-workflow-collapsed:server:agent";

const reviewWorkflow: DevWorkflowState = {
  stage: "review",
  plan: "只改脚本。",
  pendingPlan: false,
  needsYou: true,
  skipped: ["mockup"],
  notes: { review: "看清单。" },
};

describe("workflow memory", () => {
  beforeEach(async () => {
    await AsyncStorage.removeItem(workflowKey);
    await AsyncStorage.removeItem(collapsedKey);
    vi.clearAllMocks();
  });

  it("starts collapsed until the user expands it", async () => {
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(true);
    await rememberWorkflowCollapsed("server", "agent", false);
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(false);
    await rememberWorkflowCollapsed("server", "agent", true);
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(true);
  });

  it("restores a workflow only while its timeline rewind is unchanged", async () => {
    await rememberWorkflow("server", "agent", reviewWorkflow, "epoch-1:5");
    await expect(readRememberedWorkflow("server", "agent", "epoch-1:5")).resolves.toEqual(
      reviewWorkflow,
    );
    await expect(readRememberedWorkflow("server", "agent", "epoch-1:7")).resolves.toBeNull();
    await rememberWorkflow("server", "agent", { ...reviewWorkflow, needsYou: false }, "epoch-1:7");
    await expect(readRememberedWorkflow("server", "agent", "epoch-1:7")).resolves.toMatchObject({
      needsYou: false,
    });
  });

  it("does not keep a pending-only plan as a permanent snapshot", async () => {
    await rememberWorkflow(
      "server",
      "agent",
      { ...reviewWorkflow, stage: "plan", plan: "待审批计划", pendingPlan: true },
      null,
    );
    await expect(readRememberedWorkflow("server", "agent", null)).resolves.toMatchObject({
      stage: "plan",
      plan: null,
      pendingPlan: false,
    });
  });

  it("sanitizes malformed cached fields and supports forgetting", async () => {
    await AsyncStorage.setItem(
      workflowKey,
      JSON.stringify({
        stage: "plan",
        plan: 123,
        skipped: ["bogus", "mockup"],
        notes: { plan: "有效记录", bad: 42 },
      }),
    );
    await expect(readRememberedWorkflow("server", "agent", null)).resolves.toEqual({
      stage: "plan",
      plan: null,
      pendingPlan: false,
      needsYou: true,
      skipped: ["mockup"],
      notes: { plan: "有效记录" },
    });
    await forgetWorkflow("server", "agent");
    await expect(readRememberedWorkflow("server", "agent", null)).resolves.toBeNull();
  });

  it("keeps the UI usable when storage rejects", async () => {
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("read failed"));
    await expect(readRememberedWorkflow("server", "agent")).resolves.toBeNull();
    vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("write failed"));
    await expect(rememberWorkflow("server", "agent", reviewWorkflow)).resolves.toBeUndefined();
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("read failed"));
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(true);
  });
});
