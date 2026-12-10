import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { getPaseoToolActionLabel } from "@getpaseo/protocol/paseo-tool-presentation/index";
import { buildToolCallDisplayModel } from "@getpaseo/protocol/tool-call-display";
import { isTurnTrigger } from "@/agent-stream/turn-membership";
import { describeToolCall } from "@/tool-calls/detail-level/grouping";
import type { ChatAppearanceCounts, StreamItem } from "@/types/stream";

/** The activity kinds the personal chat appearance counts, in display order. */
export type ChatAppearanceCategory = keyof ChatAppearanceCounts;

export interface ChatAppearanceActivity {
  category: ChatAppearanceCategory;
  /** The subject of the card: a file path, command or query; empty for a thought. */
  title: string;
  /** The original tool or thought detail, shown when the card opens. */
  detail: string;
}

const DIRECT_SEARCH_TOOL_SUFFIX_PATTERN = /(?:^|[_.:/])(?:web_search|llm_context)$/;
const NATIVE_TOOL_PATTERN =
  /(?:^|[_.:/])(?:askuserquestion|ask_user_question|request_user_input|exitplanmode|exit_plan_mode|speak)$/;

export function createChatAppearanceCounts(): ChatAppearanceCounts {
  return { thought: 0, read: 0, search: 0, edit: 0, write: 0, command: 0, other: 0 };
}

export function hasChatAppearanceWork(counts: ChatAppearanceCounts): boolean {
  return Object.values(counts).some((count) => count > 0);
}

export function hasSameChatAppearanceCounts(
  a: ChatAppearanceCounts | undefined,
  b: ChatAppearanceCounts | undefined,
): boolean {
  if (!a || !b) return a === b;
  const keys = Object.keys(a) as ChatAppearanceCategory[];
  return keys.every((key) => a[key] === b[key]);
}

function editBody(detail: Extract<ToolCallDetail, { type: "edit" }>): string {
  return detail.unifiedDiff ?? detail.newString ?? detail.oldString ?? "";
}

function searchBody(detail: Extract<ToolCallDetail, { type: "search" }>): string {
  if (detail.content) return detail.content;
  const webResults = detail.webResults
    ?.map((result) => `${result.title}\n${result.url}`)
    .join("\n\n");
  if (webResults) return webResults;
  return detail.filePaths?.join("\n") ?? "";
}

function detailBody(detail: ToolCallDetail): string {
  switch (detail.type) {
    case "read":
      return detail.content ?? "";
    case "edit":
      return editBody(detail);
    case "write":
      return detail.content ?? "";
    case "search":
      return searchBody(detail);
    case "shell":
      return detail.output ?? "";
    case "fetch":
      return detail.result ?? "";
    case "worktree_setup":
      return detail.log;
    case "sub_agent":
      return detail.log ?? "";
    case "plain_text":
      return detail.text ?? "";
    case "unknown":
    case "plan":
      return "";
  }
}

function categoryFor(detail: ToolCallDetail, toolName: string): ChatAppearanceCategory | null {
  if (detail.type === "plan") return null;
  switch (detail.type) {
    case "read":
      return "read";
    case "search":
      return "search";
    case "edit":
      return "edit";
    case "write":
      return "write";
    case "shell":
      return "command";
    default:
      return DIRECT_SEARCH_TOOL_SUFFIX_PATTERN.test(toolName.trim().toLowerCase())
        ? "search"
        : "other";
  }
}

/**
 * The card a completed tool call or ready thought becomes in the personal chat appearance.
 * Pending permissions, plans, questions, failures and notifications stay in their native rows,
 * so they return null; callers keep those rows visible and out of the summary.
 */
export function getChatAppearanceActivity(item: StreamItem): ChatAppearanceActivity | null {
  if (item.kind === "thought") {
    const detail = item.text.trim();
    if (item.status !== "ready" || !detail || detail.length > 16_000) return null;
    return { category: "thought", title: "", detail };
  }
  if (item.kind !== "tool_call" || isTurnTrigger(item)) return null;

  const descriptor = describeToolCall(item);
  if (descriptor.status !== "completed" || descriptor.error != null) return null;
  if (NATIVE_TOOL_PATTERN.test(descriptor.name.trim().toLowerCase())) return null;
  // Paseo lifecycle calls read as native notifications rather than work cards.
  if (getPaseoToolActionLabel(descriptor.name, descriptor.mcp)) return null;

  const rawDetail = descriptor.detail;
  if (rawDetail.type === "unknown") return null;
  if (rawDetail.type === "shell" && rawDetail.exitCode != null && rawDetail.exitCode !== 0) {
    return null;
  }
  const detail = detailBody(rawDetail);
  if (!detail.trim() || detail.length > 16_000) return null;
  const category = categoryFor(rawDetail, descriptor.name);
  if (!category) return null;

  const display = buildToolCallDisplayModel({
    name: descriptor.name,
    mcp: descriptor.mcp,
    status: "completed",
    error: null,
    detail: descriptor.detail,
    metadata: descriptor.metadata,
  });

  return {
    category,
    title: display.summary || display.displayName,
    detail,
  };
}
