import { useState } from "react"
import { toast } from "sonner"
import { Label } from "@/components/ui/label"
import { Unauthorized } from "@/lib/api"

/** Runs an API call, toasting failures (and the success message, if given). */
export async function act(p: Promise<unknown>, ok?: string): Promise<boolean> {
  try {
    await p
    if (ok) toast.success(ok)
    return true
  } catch (e) {
    if (e instanceof Unauthorized) location.reload()
    else toast.error(e instanceof Error ? e.message : String(e))
    return false
  }
}

export function ScreenHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-2 bg-background/95 px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3 backdrop-blur lg:px-6 lg:pt-6">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <div className="flex items-center gap-1">{children}</div>
    </header>
  )
}

/** A destructive action that needs a second tap, instead of a modal confirm. */
export function useConfirm(timeout = 3000) {
  const [armed, setArmed] = useState(false)
  return {
    armed,
    run(f: () => void) {
      if (armed) { setArmed(false); f(); return }
      setArmed(true)
      setTimeout(() => setArmed(false), timeout)
    },
  }
}

/** A labelled form control with a line explaining what it's for. */
export function Field({ id, label, help, children }: { id: string; label: string; help?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  )
}
