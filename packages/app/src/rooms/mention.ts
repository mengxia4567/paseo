const MENTION_PATTERN = /(?:^|[^\p{L}\p{N}\p{M}._%+-])@([\p{L}\p{N}\p{M}_-]+)/gu;
const ACTIVE_MENTION_PATTERN = /(?:^|[^\p{L}\p{N}\p{M}._%+-])@([\p{L}\p{N}\p{M}_-]*)$/u;
const EMAIL_LOCAL_CHARACTER = /^[\p{L}\p{N}._%+-]$/u;
const EMAIL_DOMAIN_CHARACTER = /^[\p{L}\p{N}-]$/u;
const LETTER_NUMBER_CHARACTER = /^[\p{L}\p{N}]$/u;

export interface MentionQuery {
  start: number;
  query: string;
}

export interface SplitMentionOptions {
  handles?: readonly string[];
}

export function normalizeRoomHandleKey(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function maskMatchedRanges(text: string, ranges: Iterable<{ start: number; end: number }>): string {
  const chars = text.split("");
  for (const range of ranges) {
    for (let index = Math.max(0, range.start); index < range.end; index += 1) {
      if (chars[index] !== "\n") chars[index] = " ";
    }
  }
  return chars.join("");
}

function maskLines(text: string, predicate: (line: string) => boolean): string {
  const ranges: Array<{ start: number; end: number }> = [];
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    if (predicate(text.slice(lineStart, lineEnd))) {
      ranges.push({ start: lineStart, end: lineEnd });
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  return maskMatchedRanges(text, ranges);
}

function previousCodePointStart(text: string, index: number): number {
  if (index <= 0) return -1;
  const previous = index - 1;
  const low = text.charCodeAt(previous);
  if (low >= 0xdc00 && low <= 0xdfff && previous > 0) {
    const high = text.charCodeAt(previous - 1);
    if (high >= 0xd800 && high <= 0xdbff) return previous - 1;
  }
  return previous;
}

function scanEmailLocalStart(text: string, atIndex: number): number {
  let start = atIndex;
  while (start > 0) {
    const codeUnitStart = previousCodePointStart(text, start);
    const character = String.fromCodePoint(text.codePointAt(codeUnitStart) ?? 0);
    if (!EMAIL_LOCAL_CHARACTER.test(character)) break;
    start = codeUnitStart;
  }
  return start;
}

function scanEmailDomainEnd(text: string, start: number): { end: number; dotSegments: number } {
  let cursor = start + 1;
  let end = cursor;
  let dotSegments = 0;
  let firstSegment = true;
  while (cursor < text.length) {
    const segmentStart = cursor;
    while (cursor < text.length) {
      const character = String.fromCodePoint(text.codePointAt(cursor) ?? 0);
      if (!EMAIL_DOMAIN_CHARACTER.test(character)) break;
      cursor += character.length;
    }
    if (cursor === segmentStart) break;
    end = cursor;
    if (firstSegment) {
      firstSegment = false;
    } else {
      dotSegments += 1;
    }
    if (text[cursor] !== ".") break;
    const next = cursor + 1;
    if (next >= text.length) break;
    if (!EMAIL_DOMAIN_CHARACTER.test(String.fromCodePoint(text.codePointAt(next) ?? 0))) break;
    cursor = next;
  }
  return { end, dotSegments };
}

function maskEmailAt(text: string, atIndex: number): { start: number; end: number } | null {
  const start = scanEmailLocalStart(text, atIndex);
  if (start === atIndex) return null;
  const { end, dotSegments } = scanEmailDomainEnd(text, atIndex);
  return dotSegments > 0 ? { start, end } : null;
}

function maskEmailsLinear(text: string): string {
  const ranges: Array<{ start: number; end: number }> = [];
  let atIndex = text.indexOf("@");
  while (atIndex !== -1) {
    const range = maskEmailAt(text, atIndex);
    if (range) {
      ranges.push(range);
      atIndex = text.indexOf("@", range.end);
    } else {
      atIndex = text.indexOf("@", atIndex + 1);
    }
  }
  return ranges.length > 0 ? maskMatchedRanges(text, ranges) : text;
}

function codePointBefore(text: string, index: number): string | null {
  const start = previousCodePointStart(text, index);
  return start < 0 ? null : String.fromCodePoint(text.codePointAt(start) ?? 0);
}

function codePointAt(text: string, index: number): string | null {
  if (index >= text.length) return null;
  return String.fromCodePoint(text.codePointAt(index) ?? 0);
}

function curlyQuoteCloseMap(
  text: string,
  lineStart: number,
  lineEnd: number,
  opening: string,
  closing: string,
): Map<number, number> {
  const openings: number[] = [];
  const closes: number[] = [];
  for (let index = lineStart; index < lineEnd; index += 1) {
    const character = text[index];
    if (character === opening) openings.push(index);
    else if (character === closing) closes.push(index + 1);
  }
  const pairs = new Map<number, number>();
  let closeIndex = 0;
  for (const openingIndex of openings) {
    while (closeIndex < closes.length && closes[closeIndex]! <= openingIndex) {
      closeIndex += 1;
    }
    if (closeIndex >= closes.length) break;
    pairs.set(openingIndex, closes[closeIndex]!);
  }
  return pairs;
}

interface CurlyQuoteScopes {
  double: Map<number, number> | null;
  single: Map<number, number> | null;
}

function pairedDelimiterEnd(
  text: string,
  index: number,
  lineEnd: number,
  delimiter: string,
): number | null {
  const close = text.indexOf(delimiter, index + 1);
  return close >= 0 && close < lineEnd ? close + 1 : null;
}

function curlyQuoteMaskEnd(
  text: string,
  index: number,
  lineStart: number,
  lineEnd: number,
  scopes: CurlyQuoteScopes,
): number | null {
  const character = text[index];
  if (character !== "“" && character !== "‘") return null;
  const double = character === "“";
  let closes = double ? scopes.double : scopes.single;
  if (!closes) {
    closes = curlyQuoteCloseMap(text, lineStart, lineEnd, character, double ? "”" : "’");
    if (double) scopes.double = closes;
    else scopes.single = closes;
  }
  return closes.get(index) ?? null;
}

function singleQuoteMaskEnd(text: string, index: number, lineEnd: number): number | null {
  const before = codePointBefore(text, index);
  if (before && LETTER_NUMBER_CHARACTER.test(before)) return null;
  const close = text.indexOf("'", index + 1);
  if (close < 0 || close >= lineEnd) return null;
  const after = codePointAt(text, close + 1);
  return !after || !LETTER_NUMBER_CHARACTER.test(after) ? close + 1 : null;
}

function quotedOrCodeMaskEnd(
  text: string,
  index: number,
  lineStart: number,
  lineEnd: number,
  scopes: CurlyQuoteScopes,
): number | null {
  const character = text[index];
  if (character === "`" || character === '"') {
    return pairedDelimiterEnd(text, index, lineEnd, character);
  }
  if (character === "“" || character === "‘") {
    return curlyQuoteMaskEnd(text, index, lineStart, lineEnd, scopes);
  }
  return character === "'" ? singleQuoteMaskEnd(text, index, lineEnd) : null;
}

function maskCodeAndQuotesLinear(text: string): string {
  const ranges: Array<{ start: number; end: number }> = [];
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const curlyScopes: CurlyQuoteScopes = { double: null, single: null };
    let index = lineStart;
    while (index < lineEnd) {
      const end = quotedOrCodeMaskEnd(text, index, lineStart, lineEnd, curlyScopes);
      if (end !== null) {
        ranges.push({ start: index, end });
        index = end;
        continue;
      }
      index += 1;
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  return ranges.length > 0 ? maskMatchedRanges(text, ranges) : text;
}

export function maskRoomIgnoredMentionRegions(text: string): string {
  let fence: { char: string; length: number } | null = null;
  let masked = maskLines(text, (line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence.char && marker.length >= fence.length) {
        fence = null;
      }
      return true;
    }
    if (marker) {
      fence = { char: marker[0] ?? "`", length: marker.length };
      return true;
    }
    return /^\s{0,3}>/.test(line);
  });
  masked = maskCodeAndQuotesLinear(masked);
  return maskEmailsLinear(masked);
}

function mentionSpans(text: string): Array<{ start: number; end: number; handle: string }> {
  const masked = maskRoomIgnoredMentionRegions(text);
  const spans: Array<{ start: number; end: number; handle: string }> = [];
  for (const match of masked.matchAll(MENTION_PATTERN)) {
    const handle = match[1] ?? "";
    if (!handle) continue;
    const prefixLength = match[0].length - handle.length - 1;
    const start = (match.index ?? 0) + prefixLength;
    spans.push({ start, end: start + handle.length + 1, handle });
  }
  return spans;
}

export function findMentionQuery(text: string, cursor: number): MentionQuery | null {
  const clamped = Math.max(0, Math.min(cursor, text.length));
  const before = maskRoomIgnoredMentionRegions(text).slice(0, clamped);
  const match = ACTIVE_MENTION_PATTERN.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  return {
    start: before.length - query.length - 1,
    query,
  };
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
  options?: SplitMentionOptions,
): Array<{ kind: "text" | "mention"; value: string; start: number }> {
  const allowed = options?.handles ? new Set(options.handles.map(normalizeRoomHandleKey)) : null;
  const spans = mentionSpans(text).filter(
    (span) => !allowed || allowed.has(normalizeRoomHandleKey(span.handle)),
  );
  if (spans.length === 0) return [{ kind: "text", value: text, start: 0 }];

  const segments: Array<{ kind: "text" | "mention"; value: string; start: number }> = [];
  let lastIndex = 0;
  for (const span of spans) {
    if (span.start > lastIndex) {
      segments.push({
        kind: "text",
        value: text.slice(lastIndex, span.start),
        start: lastIndex,
      });
    }
    segments.push({
      kind: "mention",
      value: text.slice(span.start, span.end),
      start: span.start,
    });
    lastIndex = span.end;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex), start: lastIndex });
  }
  return segments;
}
