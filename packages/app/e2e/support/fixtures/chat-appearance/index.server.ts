import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  negotiateProviderCapabilities,
  type ProviderEvent,
  type ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";

const activities: ProviderTimelineItem[] = [
  {
    type: "reasoning",
    id: "think",
    text: "先确认列表离开时有没有记录位置，再检查返回后的恢复时机。",
  },
  {
    type: "tool_call",
    id: "read",
    callId: "read",
    name: "Read",
    status: "completed",
    error: null,
    detail: {
      type: "read",
      filePath: "src/list-view.tsx",
      content: "ListView 负责记录和恢复滚动位置。",
    },
  },
  {
    type: "tool_call",
    id: "read-test",
    callId: "read-test",
    name: "Read",
    status: "completed",
    error: null,
    detail: {
      type: "read",
      filePath: "src/list-view.test.tsx",
      content: "已有重新挂载和数据到达的测试。",
    },
  },
  {
    type: "tool_call",
    id: "edit",
    callId: "edit",
    name: "Edit",
    status: "completed",
    error: null,
    detail: {
      type: "edit",
      filePath: "src/list-view.tsx",
      unifiedDiff: "+ 数据渲染完成后恢复位置",
    },
  },
  {
    type: "tool_call",
    id: "test",
    callId: "test",
    name: "Bash",
    status: "completed",
    error: null,
    detail: {
      type: "shell",
      command: "npm test -- list-view",
      output: "8 tests passed",
      exitCode: 0,
    },
  },
];

const finalReply =
  "### 返回列表时已恢复滚动位置\n\n列表离开时记录位置，返回时等数据渲染完成再恢复。相关测试全部通过，共 8 项。\n\n```sh\nnpm test -- list-view\n```";

export default function contribute(server: PluginServerContext) {
  server.registerProvider({
    id: "chat-appearance-fixture",
    label: "Chat appearance fixture",
    async connect(request) {
      const capabilities = negotiateProviderCapabilities(request.capabilities, [
        "prompt.message",
        "permission",
      ]);
      const listeners = new Set<(event: ProviderEvent) => void>();
      const emit = (event: ProviderEvent) => listeners.forEach((listener) => listener(event));
      const pending = new Map<string, string>();
      return {
        version: 1,
        capabilities,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async close() {
          listeners.clear();
          pending.clear();
        },
        async send(input) {
          queueMicrotask(() => {
            if (input.type === "catalog") {
              emit({
                type: "catalog",
                requestId: input.requestId,
                catalog: {
                  models: [{ id: "fixture", label: "Fixture" }],
                  modes: [{ id: "build", label: "Build" }],
                  defaultModel: "fixture",
                  defaultMode: "build",
                },
              });
            } else if (input.type === "session.open") {
              emit({
                type: "session.opened",
                requestId: input.requestId,
                sessionId: input.sessionId,
                cwd: input.config.cwd,
                capabilities,
                restoration: "core",
              });
              emit({
                type: "session.ready",
                requestId: input.requestId,
                sessionId: input.sessionId,
              });
            } else if (input.type === "session.prompt" && input.prompt.input.type === "message") {
              const { sessionId, prompt } = input;
              const turnId = randomUUID();
              const text = input.prompt.input.content
                .map((part) => (part.type === "text" ? part.text : ""))
                .join("");
              const item = (entry: ProviderTimelineItem) =>
                emit({
                  type: "timeline.item",
                  sessionId,
                  item: {
                    ...entry,
                    id: `${turnId}:${entry.id}`,
                    ...(entry.type === "tool_call" ? { callId: `${turnId}:${entry.callId}` } : {}),
                  },
                });
              item({
                type: "user_message",
                id: "user",
                text,
                clientMessageId: prompt.clientMessageId,
              });
              emit({
                type: "session.prompt_result",
                sessionId,
                clientMessageId: prompt.clientMessageId,
                result: { type: "turn", turnId },
              });
              emit({ type: "session.turn", sessionId, turnId, state: "started" });
              const empty = text.startsWith("无过程");
              if (!empty) {
                for (const activity of activities.slice(0, -1)) item(activity);
                if (text.startsWith("等待授权")) {
                  pending.set(sessionId, turnId);
                  emit({
                    type: "session.permission",
                    sessionId,
                    request: {
                      id: turnId,
                      name: "Bash",
                      kind: "tool",
                      title: "等待命令执行授权",
                      detail: { type: "shell", command: "npm test -- list-view" },
                      actions: [
                        { id: "allow", label: "允许", behavior: "allow" },
                        { id: "deny", label: "拒绝", behavior: "deny" },
                      ],
                    },
                  });
                  return;
                }
                if (text.startsWith("失败"))
                  item({
                    type: "tool_call",
                    id: "failed",
                    callId: "failed",
                    name: "Bash",
                    status: "failed",
                    error: { message: "等待列表数据超时" },
                    detail: {
                      type: "shell",
                      command: "npm test -- first-attempt",
                      output: "等待列表数据超时",
                      exitCode: 1,
                    },
                  });
                item(activities.at(-1)!);
              }
              item({
                type: "assistant_message",
                id: "reply",
                text: empty ? "可以保留列表滚动位置" : finalReply,
              });
              emit({
                type: "session.turn",
                sessionId,
                turnId,
                state: "completed",
                ...(empty ? {} : { metrics: [{ label: "输入", value: "1,240" }] }),
              });
            } else if (input.type === "session.permission") {
              const { sessionId, permissionId, response } = input;
              if (pending.get(sessionId) !== permissionId) return;
              pending.delete(sessionId);
              emit({ type: "session.permission_resolved", sessionId, permissionId });
              const allowed = response.behavior === "allow";
              emit({
                type: "timeline.item",
                sessionId,
                item: allowed
                  ? { type: "assistant_message", id: `${permissionId}:reply`, text: finalReply }
                  : {
                      type: "notification",
                      id: `${permissionId}:denied`,
                      level: "error",
                      message: "执行未获授权：测试命令未执行。",
                    },
              });
              emit({ type: "session.turn", sessionId, turnId: permissionId, state: "completed" });
            } else if (input.type === "session.close") {
              pending.delete(input.sessionId);
              emit({ type: "session.closed", sessionId: input.sessionId });
              emit({ type: "request.completed", requestId: input.requestId });
            }
          });
        },
      };
    },
  });
  return () => {};
}
