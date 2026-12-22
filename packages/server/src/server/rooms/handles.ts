export const RESERVED_ROOM_HANDLES = new Set(["human", "all", "system"]);

export function normalizeRoomHandleKey(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

export function roomHandleBase(input: { title?: string | null; agentId: string }): string {
  const fromTitle = sanitizeHandleSource(input.title ?? "");
  if (fromTitle) return fromTitle;
  const fromId = sanitizeHandleSource(input.agentId);
  return fromId || "agent";
}

export function generateRoomHandle(input: {
  title?: string | null;
  agentId: string;
  existingHandles: Iterable<string>;
}): string {
  const base = roomHandleBase(input);
  const used = new Set<string>();
  for (const handle of input.existingHandles) {
    used.add(normalizeRoomHandleKey(handle));
  }
  let candidate = base;
  let suffix = 2;
  while (RESERVED_ROOM_HANDLES.has(candidate) || used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function sanitizeHandleSource(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}
