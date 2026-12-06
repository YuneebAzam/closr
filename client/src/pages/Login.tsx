import { useState } from 'react'
import { sb } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export default function Login() {
  const [email, setEmail] = useState('')
  const [pass, setPass] = useState('')
  const [msg, setMsg] = useState<{ t: string; ok?: boolean }>({ t: '' })
  const [busy, setBusy] = useState<'in' | 'up' | null>(null)

  const signIn = async () => {
    setBusy('in'); setMsg({ t: '' })
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password: pass })
    setBusy(null); if (error) setMsg({ t: error.message })
  }
  const signUp = async () => {
    setBusy('up'); setMsg({ t: '' })
    const { data, error } = await sb.auth.signUp({ email: email.trim(), password: pass })
    setBusy(null); if (error) return setMsg({ t: error.message })
    if (!data.session) setMsg({ t: 'Account created. Check your email to confirm, then sign in.', ok: true })
  }

  return (
    <div className="grid min-h-[100dvh] place-items-center bg-background px-6">
      <div className="w-full max-w-[400px] rounded-2xl border border-border bg-card p-7 shadow-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <img src="/brand/mark-blue.png" alt="" className="h-6 w-6 dark:hidden" />
          <img src="/brand/mark-white.png" alt="" className="hidden h-6 w-6 dark:block" />
          <span className="text-xl font-semibold tracking-tight">Closr</span>
        </div>
        <h1 className="text-lg font-bold tracking-tight">Sign in</h1>
        <p className="mt-1 text-sm text-muted-foreground">Real-time sales coaching.</p>
        <div className="mt-6 space-y-4">
          <div>
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="pass">Password</Label>
            <Input id="pass" type="password" autoComplete="current-password" value={pass}
              onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') signIn() }} />
          </div>
          <Button className="w-full" size="lg" disabled={busy !== null} onClick={signIn}>{busy === 'in' ? 'Signing in…' : 'Sign in'}</Button>
          <Button className="w-full" size="lg" variant="outline" disabled={busy !== null} onClick={signUp}>{busy === 'up' ? 'Creating…' : 'Create an account'}</Button>
          {msg.t && <p className={`text-[13px] ${msg.ok ? 'text-primary' : 'text-destructive'}`}>{msg.t}</p>}
        </div>
      </div>
    </div>
  )
}
