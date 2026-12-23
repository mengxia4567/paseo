let viewing: { serverId: string; roomId: string; engaged: boolean } | null = null;

export function setViewingRoom(
  serverId: string | null,
  roomId: string | null,
  engaged = false,
): void {
  viewing = serverId && roomId ? { serverId, roomId, engaged } : null;
}

export function isViewingRoom(serverId: string, roomId: string): boolean {
  return viewing?.serverId === serverId && viewing.roomId === roomId;
}

export function isActivelyViewingRoom(serverId: string, roomId: string): boolean {
  return isViewingRoom(serverId, roomId) && viewing?.engaged === true;
}

export function getViewingRoom(): { serverId: string; roomId: string; engaged: boolean } | null {
  return viewing;
}
