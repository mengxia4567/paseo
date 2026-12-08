import { getIsElectron, isWeb } from "@/constants/platform";

export function usesPersonalWebLogin(): boolean {
  return (
    isWeb &&
    !getIsElectron() &&
    typeof window !== "undefined" &&
    (window as Window & { __PASEO_PERSONAL_ACCESS__?: boolean }).__PASEO_PERSONAL_ACCESS__ === true
  );
}

export async function signOutPersonal(): Promise<void> {
  if (!usesPersonalWebLogin()) return;
  const response = await fetch("/api/personal-access/logout", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
  });
  if (!response.ok) throw new Error("Could not revoke web session");
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel("paseo-web-session");
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is same-origin.
    channel.postMessage("logout");
    channel.close();
  }
  window.location.reload();
}
