const MENTION_PATTERN = /(^|[\s(（])@([A-Za-z0-9_\-\u4e00-\u9fff]+)/g;

export interface MentionQuery {
  start: number;
  query: string;
}

export function findMentionQuery(text: string, cursor: number): MentionQuery | null {
  const before = text.slice(0, cursor);
  const match = /(^|[\s(（])@([A-Za-z0-9_\-\u4e00-\u9fff]*)$/.exec(before);
  if (!match) return null;
  const query = match[2] ?? "";
  const start = before.length - query.length - 1;
  return { start, query };
}

export function insertMention(
  text: string,
  cursor: number,
  handle: string,
): {
  text: string;
  cursor: number;
} {
  const mention = findMentionQuery(text, cursor);
  if (!mention) {
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/\s$/.test(prefix) ? " " : "";
    const inserted = `${spacer}@${handle} `;
    return { text: `${prefix}${inserted}${suffix}`, cursor: prefix.length + inserted.length };
  }
  const next = `${text.slice(0, mention.start)}@${handle} ${text.slice(cursor)}`;
  return { text: next, cursor: mention.start + handle.length + 2 };
}

export function splitMentionSegments(
  text: string,
): Array<{ kind: "text" | "mention"; value: string; start: number }> {
  const segments: Array<{ kind: "text" | "mention"; value: string; start: number }> = [];
  let lastIndex = 0;
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const index = match.index ?? 0;
    const prefix = match[1] ?? "";
    const handle = match[2] ?? "";
    const mentionStart = index + prefix.length;
    if (mentionStart > lastIndex) {
      segments.push({
        kind: "text",
        value: text.slice(lastIndex, mentionStart),
        start: lastIndex,
      });
    }
    segments.push({ kind: "mention", value: `@${handle}`, start: mentionStart });
    lastIndex = mentionStart + handle.length + 1;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex), start: lastIndex });
  }
  return segments.length > 0 ? segments : [{ kind: "text", value: text, start: 0 }];
}
