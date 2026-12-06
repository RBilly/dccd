import { useCallback, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { toast } from "sonner"
import { Download as DownloadIcon, LogOut, Search as SearchIcon, Server, Settings as SettingsIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Toaster } from "@/components/ui/sonner"
import { api, url, useDccd, type Dccd, type Network } from "@/lib/api"
import { cn } from "@/lib/utils"
import { parseIrcUrl, type IrcLink } from "@/lib/format"
import { enablePush } from "@/lib/notify"
import { act } from "@/components/common"
import { Login } from "@/components/login"
import { DownloadsScreen } from "@/components/downloads"
import { NetworkForm, NetworksScreen, prefilled, saveNetwork } from "@/components/networks"
import { AddPacks } from "@/components/add-packs"
import { ConsolePanel, type ConsoleAt } from "@/components/console"
import { SettingsScreen } from "@/components/settings"
import { SearchScreen } from "@/components/search"

const SCREENS = ["downloads", "search", "networks", "settings"] as const // bottom bar order
type Screen = typeof SCREENS[number]

/** Phone: a sideways swipe on a screen moves to the next or previous one, in bottom bar order.
 *  The screen follows the finger, then slides out while the next one slides in (or snaps back).
 *  Native listeners on purpose: swipes in drawers (React portals) would otherwise bubble up here. */
function useSwipe(screen: Screen, setScreen: (s: Screen) => void) {
  const current = useRef(screen)
  useEffect(() => { current.current = screen }, [screen])
  return useCallback((el: HTMLElement | null) => {
    if (!el) return
    let from: { x: number; y: number } | null = null
    let dragging = false
    const move = (x: number, ms = 0) => {
      el.style.transition = ms ? `transform ${ms}ms ease-out, opacity ${ms}ms ease-out` : "none"
      el.style.transform = x ? `translateX(${x}px)` : ""
      el.style.opacity = x ? String(1 - Math.min(0.5, Math.abs(x) / innerWidth)) : ""
    }
    const neighbor = (dx: number) => SCREENS[SCREENS.indexOf(current.current) + (dx < 0 ? 1 : -1)]
    const start = (e: TouchEvent) => {
      const t = e.touches[0]
      dragging = false
      // not from the screen's edges (the browser's own back/forward swipe), nor inside a text field
      from = e.touches.length === 1 && t.clientX > 24 && t.clientX < innerWidth - 24
        && !(e.target as Element).closest("input, textarea") ? { x: t.clientX, y: t.clientY } : null
    }
    const drag = (e: TouchEvent) => {
      if (!from) return
      const dx = e.touches[0].clientX - from.x, dy = e.touches[0].clientY - from.y
      if (!dragging) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
        if (Math.abs(dx) <= 2 * Math.abs(dy)) { from = null; return } // scrolling, not swiping
        dragging = true
      }
      move(neighbor(dx) ? dx : dx / 4) // no screen that way: resist
    }
    const end = (e: TouchEvent) => {
      if (!from) return
      const dx = e.changedTouches[0].clientX - from.x
      const next = dragging && Math.abs(dx) > 60 ? neighbor(dx) : undefined
      from = null
      if (!dragging) return
      if (!next) { move(0, 200); return }
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { move(0); setScreen(next); return }
      const w = Math.sign(dx) * innerWidth
      move(w, 150)
      setTimeout(() => {
        flushSync(() => setScreen(next))
        move(-w / 3) // the next screen comes in from the other side
        el.getBoundingClientRect() // apply that before animating from it
        move(0, 200)
      }, 150)
    }
    el.addEventListener("touchstart", start, { passive: true })
    el.addEventListener("touchmove", drag, { passive: true })
    el.addEventListener("touchend", end, { passive: true })
    el.addEventListener("touchcancel", end, { passive: true })
    return () => {
      el.removeEventListener("touchstart", start); el.removeEventListener("touchmove", drag)
      el.removeEventListener("touchend", end); el.removeEventListener("touchcancel", end)
    }
  }, [setScreen])
}

export default function App() {
  const s = useDccd()
  const [screen, setScreen] = useState<Screen>("downloads")
  const [consoleAt, setConsoleAt] = useState<ConsoleAt | null>(null)
  const [newNet, setNewNet] = useState<{ net: Network; channel: string } | null>(null) // link to a server not added yet
  const [packsFor, setPacksFor] = useState<{ network: string; channel: string; note: string } | null>(null)

  /** An irc:// link (clicked on a site like xdcc.eu, or pasted): join its channel, then ask for packs.
   *  A known server joins right away; a new one opens a filled-in form first (it needs your nick). */
  async function openLink(l: IrcLink) {
    const known = s.networks.find(n => n.Host.toLowerCase() === l.host)
    if (!known) { setNewNet({ net: prefilled(s, l), channel: l.channel }); return }
    // The link's channel is where its bots listen: keep it in the network's bot channels (joined now and on every connect).
    const listed = !l.channel || [...known.JoinFirst ?? [], ...known.Channels ?? []].some(c => c.Name.toLowerCase() === l.channel.toLowerCase())
    if (!listed || known.Disabled) {
      const Channels = listed ? known.Channels : [...(known.Channels ?? []), { Name: l.channel, Key: l.key }]
      if (!await act(saveNetwork({ ...known, Disabled: false, Channels }))) return
    }
    askPacks(known.Name, l.channel, known.Connected)
  }
  function askPacks(network: string, channel: string, connected: boolean) {
    const where = channel ? `${channel} on ${network}` : network
    setScreen("downloads")
    setPacksFor({ network, channel, note: `${connected ? "PackRate is in" : "PackRate joins"} ${where}${connected ? "" : " once connected"}. Paste the /msg line from the pack list, or enter the bot and pack number.` })
  }

  // Browsers that already allow notifications get pushes (renewing the subscription if the server lost it).
  useEffect(() => { if (s.authed) enablePush().catch(() => {}) }, [s.authed])

  // Running downloads on the installed app's icon (where the platform supports badges).
  const running = s.downloads.filter(d => d.State === "transferring").length
  useEffect(() => { navigator.setAppBadge?.(running).catch(() => {}) }, [running])

  // Clicked irc:// links arrive as /open?url=... (set up in Settings); after login if needed.
  useEffect(() => {
    if (!s.authed || location.pathname !== new URL(url("/open")).pathname) return
    const l = parseIrcUrl(new URLSearchParams(location.search).get("url") ?? "")
    history.replaceState(null, "", document.baseURI)
    if (!l) { toast.error("That isn't an irc:// link"); return }
    openLink(l)
  }, [s.authed])

  const swipe = useSwipe(screen, setScreen)

  if (s.authed === null) return null
  if (!s.authed) return <><Login onLogin={s.reload} /><Toaster position="top-center" /></>

  const tabs = [
    { id: "downloads", label: "Downloads", icon: DownloadIcon },
    { id: "search", label: "Search", icon: SearchIcon },
    { id: "networks", label: "Networks", icon: Server, dot: s.networks.some(n => !n.Disabled && !n.Idle && !n.Connected) },
    { id: "settings", label: "Settings", icon: SettingsIcon },
  ] as const
  const logout = () => act(api("POST", "/logout")).then(() => s.setAuthed(false))

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col overflow-x-clip lg:max-w-none lg:flex-row">
      <Sidebar s={s} tabs={tabs} screen={screen} setScreen={setScreen} logout={logout}
        openConsole={n => setConsoleAt({ network: n })} />

      <main ref={swipe} className="min-w-0 flex-1 pb-20 lg:pb-0">
        {screen === "downloads" && <DownloadsScreen s={s} logout={logout} />}
        {screen === "networks" && <NetworksScreen s={s}
          openConsole={(network, channel) => setConsoleAt({ network, channel })} onLink={openLink} />}
        {screen === "settings" && <SettingsScreen s={s} />}
        {/* kept mounted: the search and its results survive switching screens (not logging out or reloading) */}
        <div hidden={screen !== "search"}><SearchScreen s={s} /></div>
      </main>

      {/* phone: bottom bar */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        <div className="mx-auto grid h-16 max-w-2xl grid-cols-4">
          {tabs.map(t => (
            <button key={t.id} onClick={() => setScreen(t.id)} aria-current={screen === t.id ? "page" : undefined}
              className={cn("flex flex-col items-center justify-center gap-1 text-[11px]",
                screen === t.id ? "font-medium text-foreground" : "text-muted-foreground")}>
              <span className="relative">
                <t.icon className="size-5" />
                {t.id === "downloads" && running > 0 && <span aria-label={`${running} running`} className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-semibold text-white tabular-nums ring-2 ring-background">{running}</span>}
                {"dot" in t && t.dot && <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-destructive ring-2 ring-background" />}
              </span>
              {t.label}
            </button>
          ))}
        </div>
      </nav>
      <NetworkForm s={s} network={newNet?.net ?? null} onClose={() => setNewNet(null)}
        onSaved={n => newNet && askPacks(n.Name, newNet.channel, false)} saveLabel="Add and join"
        purpose={newNet ? `The link points to ${newNet.net.Host}, which isn't one of your networks yet. Check your nick and add it; then PackRate joins ${newNet.channel || "the server"}.` : undefined} />
      <ConsolePanel s={s} at={consoleAt} onClose={() => setConsoleAt(null)} />
      <AddPacks s={s} open={!!packsFor} onOpenChange={o => !o && setPacksFor(null)}
        initialNetwork={packsFor?.network} initialChannel={packsFor?.channel} note={packsFor?.note} />
      <Toaster position="top-center" />
    </div>
  )
}

/** Desktop navigation: screens, network status at a glance, logout. */
function Sidebar({ s, tabs, screen, setScreen, logout, openConsole }: {
  s: Dccd
  tabs: readonly { id: Screen; label: string; icon: React.ComponentType<{ className?: string }>; dot?: boolean }[]
  screen: Screen
  setScreen: (s: Screen) => void
  logout: () => void
  openConsole: (network: string) => void
}) {
  return (
    <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r bg-muted/30 p-3 lg:flex">
      <div className="flex items-center gap-2 px-2 py-3">
        <img src="favicon.svg" alt="" className="size-8" />
        <span className="font-semibold tracking-tight">PackRate</span>
        <span className={cn("ml-auto size-2 rounded-full", s.live ? "bg-emerald-500" : "bg-amber-500")} title={s.live ? "Live" : "Reconnecting"} />
      </div>
      <nav className="mt-2 space-y-0.5">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setScreen(t.id)} aria-current={screen === t.id ? "page" : undefined}
            className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm",
              screen === t.id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:bg-background/60 hover:text-foreground")}>
            <t.icon className="size-4" />{t.label}
            {t.id === "downloads" && <span className="ml-auto text-xs tabular-nums">{s.downloads.filter(d => d.State === "transferring").length || ""}</span>}
          </button>
        ))}
      </nav>
      <div className="mt-6 px-2.5 text-xs font-medium text-muted-foreground">Networks</div>
      <div className="mt-1 space-y-0.5">
        {s.networks.map(n => (
          <button key={n.Name} onClick={() => openConsole(n.Name)} title={`Open ${n.Name} in the console`}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-background/60 hover:text-foreground">
            <span className={cn("size-2 rounded-full", n.Disabled || n.Idle ? "bg-muted-foreground/40" : n.Connected ? "bg-emerald-500" : "bg-destructive")} />
            <span className="truncate">{n.Name}</span>
            <span className="ml-auto text-xs">{n.Disabled || n.Idle ? "off" : n.Connected ? "" : "connecting"}</span>
          </button>
        ))}
      </div>
      <Button variant="ghost" className="mt-auto justify-start text-muted-foreground" onClick={logout}><LogOut />Log out</Button>
    </aside>
  )
}
