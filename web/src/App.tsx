import { useState } from "react"
import { Download as DownloadIcon, Server, Terminal } from "lucide-react"
import { Toaster } from "@/components/ui/sonner"
import { useDccd } from "@/lib/api"
import { cn } from "@/lib/utils"
import { Login } from "@/components/login"
import { DownloadsScreen } from "@/components/downloads"
import { NetworksScreen } from "@/components/networks"
import { ConsoleScreen } from "@/components/console"

type Screen = "downloads" | "networks" | "console"

export default function App() {
  const s = useDccd()
  const [screen, setScreen] = useState<Screen>("downloads")
  const [consoleNet, setConsoleNet] = useState<string>()

  if (s.authed === null) return null
  if (!s.authed) return <><Login onLogin={s.reload} /><Toaster position="top-center" /></>

  const netTrouble = s.networks.some(n => !n.Disabled && !n.Connected)
  const tabs = [
    { id: "downloads", label: "Downloads", icon: DownloadIcon },
    { id: "networks", label: "Networks", icon: Server, dot: netTrouble },
    { id: "console", label: "Console", icon: Terminal },
  ] as const

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col">
      <main className="flex-1 pb-20">
        {screen === "downloads" && <DownloadsScreen s={s} />}
        {screen === "networks" && <NetworksScreen s={s} openConsole={n => { setConsoleNet(n); setScreen("console") }} />}
        {screen === "console" && <ConsoleScreen s={s} network={consoleNet} setNetwork={setConsoleNet} />}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="mx-auto grid h-16 max-w-2xl grid-cols-3">
          {tabs.map(t => (
            <button
              key={t.id}
              onClick={() => setScreen(t.id)}
              aria-current={screen === t.id ? "page" : undefined}
              className={cn("flex flex-col items-center justify-center gap-1 text-[11px]",
                screen === t.id ? "font-medium text-foreground" : "text-muted-foreground")}
            >
              <span className="relative">
                <t.icon className="size-5" />
                {"dot" in t && t.dot && <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-destructive ring-2 ring-background" />}
              </span>
              {t.label}
            </button>
          ))}
        </div>
      </nav>
      <Toaster position="top-center" />
    </div>
  )
}
