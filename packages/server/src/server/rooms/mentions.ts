import { normalizeRoomHandleKey } from "./handles.js";

export interface RoomMentionTarget {
  agentId: string;
  handle: string;
}

export interface ParsedRoomMentions {
  memberAgentIds: Set<string>;
  all: boolean;
  human: boolean;
}

const MENTION_PATTERN = /(?:^|[^\p{L}\p{N}\p{M}._%+-])@([\p{L}\p{N}\p{M}_-]+)/gu;
const EMAIL_PATTERN = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

export function parseRoomMentions(
  text: string,
  members: readonly RoomMentionTarget[],
): ParsedRoomMentions {
  const masked = maskIgnoredMentionRegions(text);
  const membersByHandle = new Map<string, string>();
  for (const member of members) {
    membersByHandle.set(normalizeRoomHandleKey(member.handle), member.agentId);
  }

  const memberAgentIds = new Set<string>();
  let all = false;
  let human = false;
  for (const match of masked.matchAll(MENTION_PATTERN)) {
    const token = match[1];
    if (!token) continue;
    const key = normalizeRoomHandleKey(token);
    if (key === "all") {
      all = true;
      continue;
    }
    if (key === "human") {
      human = true;
      continue;
    }
    if (key === "system") continue;
    const agentId = membersByHandle.get(key);
    if (agentId) memberAgentIds.add(agentId);
  }
  return { memberAgentIds, all, human };
}

function maskIgnoredMentionRegions(text: string): string {
  const lines = text.split("\n");
  let fenceMarker: string | null = null;
  const outsideCodeAndQuotes = lines
    .map((line) => {
      const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
      if (fenceMarker) {
        if (fence && fence[0] === fenceMarker[0] && fence.length >= fenceMarker.length) {
          fenceMarker = null;
        }
        return "";
      }
      if (fence) {
        fenceMarker = fence;
        return "";
      }
      if (/^\s{0,3}>/.test(line)) return "";
      return line;
    })
    .join("\n")
    .replace(/`[^`\n]*`/g, (value) => " ".repeat(value.length))
    .replace(
      /"[^"\n]*"|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])|“[^”\n]*”|‘[^’\n]*’/gu,
      (value) => " ".repeat(value.length),
    );
  return outsideCodeAndQuotes.replace(EMAIL_PATTERN, (value) => " ".repeat(value.length));
}
