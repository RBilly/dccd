import { useSyncExternalStore } from "react"

const mq = matchMedia("(min-width: 1024px)")

/** True on wide screens, where the layout switches to sidebar + side panels. */
export const useDesktop = () =>
  useSyncExternalStore(cb => { mq.addEventListener("change", cb); return () => mq.removeEventListener("change", cb) }, () => mq.matches)
