import { useEffect, useState } from "react"
import { FolderOpen, Save } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, type Dccd, type Settings } from "@/lib/api"
import { act, Field, ScreenHeader } from "./common"

type Num = keyof Settings

const numbers: { k: Num; label: string; unit?: string; help: string }[] = [
  { k: "MaxActive", label: "Downloads at once", help: "Packs requested or downloading at the same time. Packs waiting in a bot's queue don't count." },
  { k: "MaxAttempts", label: "Attempts per pack", help: "Tries before a pack is marked failed. Each retry resumes where it stopped." },
  { k: "OfferTimeoutSec", label: "Wait for the bot", unit: "seconds", help: "How long a bot has to start sending after a request before the attempt counts as failed." },
  { k: "StallSec", label: "Stalled transfer", unit: "seconds", help: "A transfer that receives nothing for this long is stopped and retried." },
  { k: "RetryBaseSec", label: "First retry after", unit: "seconds", help: "The wait doubles after each failed attempt." },
]

export function SettingsScreen({ s }: { s: Dccd }) {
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
      <form onSubmit={submit} className="max-w-2xl space-y-8 px-4 pb-8 lg:px-6">
        <section className="space-y-2">
          <h2 className="font-medium">Download folder</h2>
          <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5">
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 font-mono text-[13px] break-all">{s.downloadDir}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Set where dccd runs, not here: the <span className="font-mono">DCCD_DOWNLOADS</span> environment variable, or in Docker the
            folder mounted on <span className="font-mono">/downloads</span> in compose.yml.
          </p>
        </section>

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
    </>
  )
}
