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
  preferredHandle?: string;
}): string {
  const base = roomHandleBase(input);
  const used = new Set<string>();
  for (const handle of input.existingHandles) {
    used.add(normalizeRoomHandleKey(handle));
  }
  if (
    input.preferredHandle &&
    !RESERVED_ROOM_HANDLES.has(input.preferredHandle) &&
    !used.has(normalizeRoomHandleKey(input.preferredHandle))
  ) {
    return input.preferredHandle;
  }
  let candidate = base;
  let suffix = 2;
  if (base === "dispatch" && input.preferredHandle !== "dispatch") {
    candidate = `${base}-2`;
    suffix = 3;
  }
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
