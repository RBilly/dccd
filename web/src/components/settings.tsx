import { useEffect, useState } from "react"
import { Bell, BellOff, BellRing, FolderOpen, Save } from "lucide-react"
import { canNotify, enablePush } from "@/lib/notify"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, type Dccd, type Settings } from "@/lib/api"
import { act, Field, ScreenHeader } from "./common"
import { IrcLinks } from "./networks"
import type { IrcLink } from "@/lib/format"

type Num = keyof Settings

const numbers: { k: Num; label: string; unit?: string; help: string }[] = [
  { k: "MaxActive", label: "Downloads at once", help: "Packs requested or downloading at the same time. Packs waiting in a bot's queue don't count." },
  { k: "MaxAttempts", label: "Attempts per pack", help: "Tries before a pack is marked failed. Each retry resumes where it stopped." },
  { k: "OfferTimeoutSec", label: "Wait for the bot", unit: "seconds", help: "How long a bot has to start sending after a request before the attempt counts as failed." },
  { k: "StallSec", label: "Stalled transfer", unit: "seconds", help: "A transfer that receives nothing for this long is stopped and retried." },
  { k: "RetryBaseSec", label: "First retry after", unit: "seconds", help: "The wait doubles after each failed attempt." },
]

/** Per browser: permission lives in the browser, not on the server. */
function Notifications() {
  const [perm, setPerm] = useState(canNotify() ? Notification.permission : "unsupported")
  return (
    <section className="space-y-2">
      <h2 className="font-medium">Notifications</h2>
      {perm === "granted" ? (
        <p className="flex items-center gap-2 text-sm"><BellRing className="size-4 text-emerald-600" />On in this browser.</p>
      ) : perm === "default" ? (
        <Button type="button" variant="outline" onClick={async () => { const p = await Notification.requestPermission(); setPerm(p); if (p === "granted") enablePush().catch(() => {}) }}><Bell />Notify me when a download finishes</Button>
      ) : (
        <p className="flex items-center gap-2 text-sm"><BellOff className="size-4 text-muted-foreground" />
          {perm === "denied" ? "Blocked in this browser. Allow notifications for this site in the browser's site settings." : "Not available here."}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {perm === "unsupported"
          ? <>Browsers only allow notifications on HTTPS pages, and PackRate is open over plain HTTP. Serve it over HTTPS to turn them on. Finished downloads still show a message on this page.</>
          : "Also when PackRate is closed or your phone is locked. With PackRate on screen, a message shows on the page instead."}
      </p>
    </section>
  )
}

export function SettingsScreen({ s, onLink }: { s: Dccd; onLink: (l: IrcLink) => void }) {
  const [v, setV] = useState<Settings>(s.settings)
  useEffect(() => setV(s.settings), [s.settings])
  const changed = JSON.stringify(v) !== JSON.stringify(s.settings)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    await act(api("PUT", "/api/settings", v), "Settings saved")
  }

  return (
    <>
      <ScreenHeader title="Settings" />
      <div className="max-w-2xl space-y-8 px-4 pb-8 lg:px-6">
        <section className="space-y-2">
          <h2 className="font-medium">Download folder</h2>
          <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5">
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 font-mono text-[13px] break-all">{s.downloadDir}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Set where PackRate runs, not here: the <span className="font-mono">DCCD_DOWNLOADS</span> environment variable, or in Docker the
            folder mounted on <span className="font-mono">/downloads</span> in compose.yml.
          </p>
        </section>

        <Notifications />
        <IrcLinks onLink={onLink} />

        <form onSubmit={submit} className="space-y-8">
          <section className="space-y-4">
            <h2 className="font-medium">Queue and retries</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {numbers.map(({ k, label, unit, help }) => (
                <Field key={k} id={`set-${k}`} label={unit ? `${label} (${unit})` : label} help={help}>
                  <Input id={`set-${k}`} type="number" min={1} required className="w-32" inputMode="numeric"
                    value={v[k] || ""} onChange={e => setV({ ...v, [k]: +e.target.value })} />
                </Field>
              ))}
            </div>
          </section>

          <div className="flex gap-2">
            <Button size="lg" type="submit" disabled={!changed}><Save />Save settings</Button>
            {changed && <Button size="lg" type="button" variant="ghost" onClick={() => setV(s.settings)}>Undo changes</Button>}
          </div>
        </form>

        <p className="text-xs text-muted-foreground">PackRate {s.version}</p>
      </div>
    </>
  )
}
