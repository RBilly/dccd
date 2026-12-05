import { toast } from "sonner"
import { url, type Download } from "./api"
import { name } from "./format"

/** Browsers only offer system notifications on HTTPS pages (or localhost). */
export const canNotify = () => isSecureContext && "Notification" in window

/** Android Chrome only shows notifications through a service worker. */
export function registerWorker() {
  if (isSecureContext && "serviceWorker" in navigator) navigator.serviceWorker.register(url("/sw.js")).catch(() => {})
}

/** A system notification while the page is in the background, an in-page toast otherwise. */
export async function notifyDone(d: Download) {
  const body = name(d)
  if (canNotify() && Notification.permission === "granted" && document.visibilityState === "hidden") {
    const opts = { body, icon: d.Poster || url("/favicon.svg"), tag: `download-${d.ID}` }
    const reg = await navigator.serviceWorker?.getRegistration()
    if (reg) await reg.showNotification("Download finished", opts)
    else new Notification("Download finished", opts)
    return
  }
  toast.success(`Downloaded ${body}`)
}
