import { normalizeRoomHandleKey } from "./handles.js";

export interface RoomMentionTarget {
  agentId: string;
  handle: string;
}

export interface ParsedRoomMentions {
  memberAgentIds: Set<string>;
  all: boolean;
  human: boolean;
  explicit: boolean;
}

interface CodePoint {
  char: string;
  width: number;
}

const LETTER_NUMBER = /^[\p{L}\p{N}]$/u;
const MENTION_TOKEN = /^[\p{L}\p{N}\p{M}_-]$/u;
const MENTION_BOUNDARY_BLOCKER = /^[\p{L}\p{N}\p{M}._%+-]$/u;
const EMAIL_LOCAL = /^[\p{L}\p{N}._%+-]$/u;
const EMAIL_DOMAIN = /^[\p{L}\p{N}-]$/u;
const WHITESPACE = /^\s$/u;

function readCodePoint(text: string, index: number): CodePoint {
  const code = text.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      return { char: text.slice(index, index + 2), width: 2 };
    }
  }
  return { char: text[index]!, width: 1 };
}

function previousCodePoint(text: string, index: number): CodePoint | null {
  if (index <= 0) return null;
  const previous = text.charCodeAt(index - 1);
  if (previous >= 0xdc00 && previous <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      return { char: text.slice(index - 2, index), width: 2 };
    }
  }
  return { char: text[index - 1]!, width: 1 };
}

function isAsciiLetterNumber(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

function isLetterNumber(char: string): boolean {
  if (char.length === 1) {
    const code = char.charCodeAt(0);
    if (code < 0x80) return isAsciiLetterNumber(code);
  }
  return LETTER_NUMBER.test(char);
}

function isMentionTokenChar(char: string): boolean {
  if (char.length === 1) {
    const code = char.charCodeAt(0);
    if (code < 0x80) {
      return isAsciiLetterNumber(code) || char === "_" || char === "-";
    }
  }
  return MENTION_TOKEN.test(char);
}

function isMentionBoundaryBlocker(char: string): boolean {
  if (char.length === 1) {
    const code = char.charCodeAt(0);
    if (code < 0x80) {
      return (
        isAsciiLetterNumber(code) ||
        char === "." ||
        char === "_" ||
        char === "%" ||
        char === "+" ||
        char === "-"
      );
    }
  }
  return MENTION_BOUNDARY_BLOCKER.test(char);
}

function isEmailLocalChar(char: string): boolean {
  if (char.length === 1) {
    const code = char.charCodeAt(0);
    if (code < 0x80) {
      return (
        isAsciiLetterNumber(code) ||
        char === "." ||
        char === "_" ||
        char === "%" ||
        char === "+" ||
        char === "-"
      );
    }
  }
  return EMAIL_LOCAL.test(char);
}

function isEmailDomainChar(char: string): boolean {
  if (char.length === 1) {
    const code = char.charCodeAt(0);
    if (code < 0x80) return isAsciiLetterNumber(code) || code === 0x2d;
  }
  return EMAIL_DOMAIN.test(char);
}

function isWhitespace(char: string): boolean {
  if (char.length === 1) {
    const code = char.charCodeAt(0);
    if (code === 0x20 || code === 0x09 || code === 0x0d) return true;
    if (code < 0x80) return false;
  }
  return WHITESPACE.test(char);
}

function readFenceMarker(
  text: string,
  lineStart: number,
  lineEnd: number,
): { char: string; length: number } | null {
  let index = lineStart;
  while (index < lineEnd) {
    const point = readCodePoint(text, index);
    if (!isWhitespace(point.char)) break;
    index += point.width;
  }
  if (index >= lineEnd) return null;
  const char = text[index];
  if (char !== "`" && char !== "~") return null;
  let end = index + 1;
  while (end < lineEnd && text[end] === char) end += 1;
  return end - index >= 3 ? { char, length: end - index } : null;
}

function isBlockquoteLine(text: string, lineStart: number, lineEnd: number): boolean {
  let index = lineStart;
  let whitespace = 0;
  while (index < lineEnd && whitespace < 4) {
    const point = readCodePoint(text, index);
    if (!isWhitespace(point.char)) break;
    whitespace += 1;
    index += point.width;
  }
  return whitespace <= 3 && index < lineEnd && text[index] === ">";
}

/**
 * Finds the end of an email starting at `start`. The scan is linear in the remaining line and
 * intentionally has no backtracking quantifiers.
 */
function matchEmailSpan(text: string, start: number, lineEnd: number): number | null {
  let index = start;
  let localLength = 0;
  while (index < lineEnd) {
    const point = readCodePoint(text, index);
    if (!isEmailLocalChar(point.char)) break;
    localLength += 1;
    index += point.width;
  }
  if (localLength === 0 || index >= lineEnd || text[index] !== "@") return null;
  index += 1;

  let domainLabelLength = 0;
  while (index < lineEnd) {
    const point = readCodePoint(text, index);
    if (!isEmailDomainChar(point.char)) break;
    domainLabelLength += 1;
    index += point.width;
  }
  if (domainLabelLength === 0) return null;

  let dottedLabels = 0;
  let lastValidEnd = -1;
  while (index < lineEnd && text[index] === ".") {
    let next = index + 1;
    let labelLength = 0;
    while (next < lineEnd) {
      const point = readCodePoint(text, next);
      if (!isEmailDomainChar(point.char)) break;
      labelLength += 1;
      next += point.width;
    }
    if (labelLength === 0) break;
    dottedLabels += 1;
    lastValidEnd = next;
    index = next;
  }
  return dottedLabels > 0 ? lastValidEnd : null;
}

function matchQuotedSpan(
  text: string,
  start: number,
  lineEnd: number,
  opening: string,
  closing: string,
): number | null {
  const close = text.indexOf(closing, start + opening.length);
  return close >= 0 && close < lineEnd ? close + closing.length : null;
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
  let index = lineStart;
  while (index < lineEnd) {
    const point = readCodePoint(text, index);
    if (point.char === opening) openings.push(index);
    else if (point.char === closing) closes.push(index + point.width);
    index += point.width;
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

interface MentionState {
  memberAgentIds: Set<string>;
  all: boolean;
  human: boolean;
  explicit: boolean;
}

interface ScanStep {
  end: number;
  masked: boolean;
}

function ignoredSpanEnd(text: string, index: number, lineEnd: number): number | null {
  const char = text[index];
  if (char === "`") {
    const close = text.indexOf("`", index + 1);
    return close >= 0 && close < lineEnd ? close + 1 : null;
  }
  if (char === '"') return matchQuotedSpan(text, index, lineEnd, '"', '"');
  if (char !== "'") return null;

  const before = previousCodePoint(text, index);
  if (before && isLetterNumber(before.char)) return null;
  const close = text.indexOf("'", index + 1);
  if (close < 0 || close >= lineEnd) return null;
  const after = close + 1 < text.length ? readCodePoint(text, close + 1).char : null;
  return !after || !isLetterNumber(after) ? close + 1 : null;
}

interface CurlyQuoteScopes {
  double: Map<number, number> | null;
  single: Map<number, number> | null;
}

function curlyQuoteStep(
  text: string,
  index: number,
  lineStart: number,
  lineEnd: number,
  scopes: CurlyQuoteScopes,
): ScanStep | null {
  const character = text[index];
  if (character !== "“" && character !== "‘") return null;
  const double = character === "“";
  let closes = double ? scopes.double : scopes.single;
  if (!closes) {
    closes = curlyQuoteCloseMap(text, lineStart, lineEnd, character, double ? "”" : "’");
    if (double) scopes.double = closes;
    else scopes.single = closes;
  }
  const close = closes.get(index);
  return close === undefined ? null : { end: close, masked: true };
}

function recordMentionToken(
  state: MentionState,
  token: string,
  membersByHandle: ReadonlyMap<string, string>,
): void {
  state.explicit = true;
  const key = normalizeRoomHandleKey(token);
  if (key === "all") {
    state.all = true;
    return;
  }
  if (key === "human") {
    state.human = true;
    return;
  }
  if (key === "system") return;
  const agentId = membersByHandle.get(key);
  if (agentId) state.memberAgentIds.add(agentId);
}

function mentionStep(
  text: string,
  index: number,
  lineEnd: number,
  previousMasked: boolean,
  state: MentionState,
  membersByHandle: ReadonlyMap<string, string>,
): ScanStep | null {
  if (text[index] !== "@") return null;
  const emailEnd = matchEmailSpan(text, index + 1, lineEnd);
  if (emailEnd !== null) return { end: emailEnd, masked: true };

  const before = previousCodePoint(text, index);
  if (!previousMasked && before && isMentionBoundaryBlocker(before.char)) {
    return { end: index + 1, masked: false };
  }
  let tokenEnd = index + 1;
  let token = "";
  while (tokenEnd < lineEnd) {
    const point = readCodePoint(text, tokenEnd);
    if (!isMentionTokenChar(point.char)) break;
    token += point.char;
    tokenEnd += point.width;
  }
  if (token.length === 0) return { end: index + 1, masked: false };
  recordMentionToken(state, token, membersByHandle);
  return { end: tokenEnd, masked: false };
}

function emailLocalStep(text: string, index: number, lineEnd: number): ScanStep | null {
  const first = readCodePoint(text, index);
  if (!isEmailLocalChar(first.char)) return null;
  const emailEnd = matchEmailSpan(text, index, lineEnd);
  if (emailEnd !== null) return { end: emailEnd, masked: true };

  let end = index + first.width;
  while (end < lineEnd) {
    const point = readCodePoint(text, end);
    if (!isEmailLocalChar(point.char)) break;
    end += point.width;
  }
  return { end, masked: false };
}

export function parseRoomMentions(
  text: string,
  members: readonly RoomMentionTarget[],
): ParsedRoomMentions {
  const membersByHandle = new Map<string, string>();
  for (const member of members) {
    membersByHandle.set(normalizeRoomHandleKey(member.handle), member.agentId);
  }

  const state: MentionState = {
    memberAgentIds: new Set<string>(),
    all: false,
    human: false,
    explicit: false,
  };
  let fence: { char: string; length: number } | null = null;
  let previousMasked = false;
  let lineStart = 0;

  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const marker = readFenceMarker(text, lineStart, lineEnd);

    if (fence) {
      if (marker && marker.char === fence.char && marker.length >= fence.length) {
        fence = null;
      }
      if (newline < 0) break;
      lineStart = newline + 1;
      previousMasked = true;
      continue;
    }
    if (marker) {
      fence = marker;
      if (newline < 0) break;
      lineStart = newline + 1;
      previousMasked = true;
      continue;
    }
    if (isBlockquoteLine(text, lineStart, lineEnd)) {
      if (newline < 0) break;
      lineStart = newline + 1;
      previousMasked = true;
      continue;
    }

    let index = lineStart;
    const curlyScopes: CurlyQuoteScopes = { double: null, single: null };
    while (index < lineEnd) {
      const curly = curlyQuoteStep(text, index, lineStart, lineEnd, curlyScopes);
      if (curly) {
        index = curly.end;
        previousMasked = curly.masked;
        continue;
      }
      const ignoredEnd = ignoredSpanEnd(text, index, lineEnd);
      if (ignoredEnd !== null) {
        index = ignoredEnd;
        previousMasked = true;
        continue;
      }

      const mention = mentionStep(text, index, lineEnd, previousMasked, state, membersByHandle);
      if (mention) {
        index = mention.end;
        previousMasked = mention.masked;
        continue;
      }

      const email = emailLocalStep(text, index, lineEnd);
      if (email) {
        index = email.end;
        previousMasked = email.masked;
        continue;
      }

      index += readCodePoint(text, index).width;
      previousMasked = false;
    }

    if (newline < 0) break;
    lineStart = newline + 1;
    previousMasked = false;
  }

  return state;
}
