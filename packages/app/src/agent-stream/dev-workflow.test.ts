import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { PendingPermission } from "@/types/shared";
import { extractPinnedPlan, parseDevWorkflowStage, readDevWorkflow } from "./dev-workflow";

function assistant(text: string, id = "a1"): StreamItem {
  return { kind: "assistant_message", id, text, timestamp: new Date("2026-12-24T00:00:00Z") };
}

describe("dev workflow markers", () => {
  it("reads the latest Chinese stage and pinned plan", () => {
    const items = [
      assistant("阶段：整理需求\n先写目标。", "a1"),
      assistant("阶段：方案规划\n\n## 计划\n先改配置，再补预览。\n\n## 验收\n网页和手机。", "a2"),
    ];
    expect(readDevWorkflow(items)).toEqual({
      stage: "plan",
      plan: "先改配置，再补预览。",
      needsYou: true,
      skipped: [],
      notes: {
        requirements: "先写目标。",
        plan: "## 计划\n先改配置，再补预览。\n\n## 验收\n网页和手机。",
      },
    });
  });

  it("stays hidden for everyday replies without a stage line", () => {
    expect(readDevWorkflow([assistant("这个报错是空指针。")])).toBeNull();
  });

  it("prefers a pending plan permission over an older plan heading", () => {
    const permissions: PendingPermission[] = [
      {
        key: "p1",
        agentId: "agent",
        request: {
          id: "p1",
          provider: "codex",
          name: "plan",
          kind: "plan",
          metadata: { planText: "用计划模式写出的方案" },
        },
      },
    ];
    expect(
      readDevWorkflow([assistant("阶段：方案规划\n\n## 计划\n旧计划")], permissions)?.plan,
    ).toBe("用计划模式写出的方案");
  });

  it("parses English stage aliases and plan headings", () => {
    expect(parseDevWorkflowStage("Stage: mockup\nSee the page.")).toBe("mockup");
    expect(parseDevWorkflowStage("Stage: Plan\nWait.")).toBe("plan");
    expect(parseDevWorkflowStage("阶段：部署验证\n只提示。")).toBe("deploy");
    expect(parseDevWorkflowStage("阶段：推送构建\n旧标记。")).toBe("deploy");
    expect(extractPinnedPlan("## Plan\nKeep the rail.\n\n## Notes\nSkip.")).toBe("Keep the rail.");
  });

  it("marks mockup skipped when planning jumps to dispatch", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n只改脚本。", "a1"),
      assistant("阶段：分派干活\n当前会话做完。", "a2"),
    ]);
    expect(workflow?.stage).toBe("dispatch");
    expect(workflow?.skipped).toEqual(["mockup"]);
  });

  it("keeps the last stage when a later reply omits the marker", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：验收\n请勾清单。", "a1"),
      assistant("清单还在，继续看空值。", "a2"),
    ]);
    expect(workflow?.stage).toBe("accept");
  });
});
