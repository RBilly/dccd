import { toast } from "sonner"
import { api, url, type Download } from "./api"
import { name } from "./format"

/** Browsers only offer system notifications on HTTPS pages (or localhost). */
export const canNotify = () => isSecureContext && "Notification" in window

/** The service worker shows notifications (Android only allows it that way) and receives pushes. */
export function registerWorker() {
  if (isSecureContext && "serviceWorker" in navigator) navigator.serviceWorker.register(url("/sw.js")).catch(() => {})
}

let pushing = false // this browser gets pushes: the service worker shows "finished" even when the page is closed

/** Subscribes this browser to the server's pushes (once notifications are allowed). Safe to repeat:
 *  the server keeps one entry per browser, and re-sending heals a server that lost its list. */
export async function enablePush(): Promise<boolean> {
  if (!canNotify() || Notification.permission !== "granted" || !("serviceWorker" in navigator)) return false
  const reg = await navigator.serviceWorker.ready
  if (!reg.pushManager) return false
  const { Key } = await api<{ Key: string }>("GET", "/api/push")
  const sub = await reg.pushManager.getSubscription() ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Key })
  await api("POST", "/api/push", sub.toJSON())
  return pushing = true
}

/** An in-page toast while the page is in front; in the background a system notification,
 *  unless pushes are on (the service worker shows that one, also when the page is frozen or closed). */
export async function notifyDone(d: Download) {
  const body = name(d)
  if (document.visibilityState === "visible") { toast.success(`Downloaded ${body}`); return }
  if (pushing || !canNotify() || Notification.permission !== "granted") return
  const opts = { body, icon: d.Poster || url("/favicon.svg"), tag: `download-${d.ID}` }
  const reg = await navigator.serviceWorker?.getRegistration()
  if (reg) await reg.showNotification("Download finished", opts)
  else new Notification("Download finished", opts)
}
