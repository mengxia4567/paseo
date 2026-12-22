let viewing: { serverId: string; roomId: string } | null = null;

export function setViewingRoom(serverId: string | null, roomId: string | null): void {
  viewing = serverId && roomId ? { serverId, roomId } : null;
}

export function isViewingRoom(serverId: string, roomId: string): boolean {
  return viewing?.serverId === serverId && viewing.roomId === roomId;
}

export function getViewingRoom(): { serverId: string; roomId: string } | null {
  return viewing;
}
