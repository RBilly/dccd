import { useState } from "react"
import { ArrowDownToLine, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { api } from "@/lib/api"

export function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError("")
    try {
      await api("POST", "/login", { Password: password })
      onLogin()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-xs space-y-6">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <ArrowDownToLine className="size-6" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight">dccd</h1>
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <Input id="password" type="password" autoFocus autoComplete="current-password"
            value={password} onChange={e => setPassword(e.target.value)} aria-invalid={!!error} />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <Button className="w-full" size="lg" disabled={busy || !password}>
          {busy && <LoaderCircle className="animate-spin" />}Log in
        </Button>
      </form>
    </div>
  )
}
