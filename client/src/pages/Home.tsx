import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import type { HomeData } from '@/lib/types'
import { fmtDate } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { DashboardSkeleton } from '@/components/Skeleton'
import { AddClientModal } from '@/components/AddClientModal'
import { Phone, UserPlus, Plus, Timer } from 'lucide-react'

type Home = HomeData & { latency?: { n: number; medianMs: number | null; p90Ms: number | null } | null }

const secs = (ms: number | null | undefined) => (ms == null ? '—' : (ms / 1000).toFixed(2) + ' s')

// The dashboard of the project build of Closr: recent calls, a way to start a call,
// and the measured latency of the last 20 cards when the server has any (NFR-001, FR-018).
export default function Home() {
  const [d, setD] = useState<Home | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const navigate = useNavigate()
  useEffect(() => { api<Home>('/api/home').then(setD) }, [])
  if (!d) return <DashboardSkeleton />

  return (
    <div className="mx-auto max-w-[1000px] px-8 py-7">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Dashboard</h2>
          <p className="text-sm text-muted-foreground">Your recent calls and clients.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowAdd(true)}><UserPlus className="h-4 w-4" /> Add client</Button>
          <Button onClick={() => navigate('/new')}><Phone className="h-4 w-4" /> Start call</Button>
        </div>
      </div>
      {showAdd && <AddClientModal onClose={() => setShowAdd(false)} onCreated={(c) => navigate(`/clients/${c.id}`)} />}

      {d.latency && d.latency.n > 0 && (
        <div className="mb-6 flex items-center gap-4 rounded-xl border border-border bg-card px-5 py-3.5">
          <Timer className="h-4 w-4 text-primary" />
          <div className="text-sm font-semibold">Time to first word</div>
          <div className="text-sm text-muted-foreground">median {secs(d.latency.medianMs)} · p90 {secs(d.latency.p90Ms)} · last {d.latency.n} cards</div>
        </div>
      )}

      <h3 className="mb-3 text-sm font-semibold">Recent calls</h3>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {d.recentCalls.length === 0 && (
          <div className="p-8 text-center text-sm text-muted-foreground">No calls yet. Start one with the Test button to see the coach work.</div>
        )}
        {d.recentCalls.map((c, i) => (
          <Link key={c.id} to={`/calls/${c.id}`}
            className={`flex items-center gap-3 px-5 py-3 transition-colors hover:bg-secondary ${i > 0 ? 'border-t border-border' : ''}`}>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{c.client === '(no client)' ? 'No client' : c.client}</div>
              <div className="truncate text-xs text-muted-foreground">{c.product_name || '—'} · {fmtDate(c.created_at)}</div>
            </div>
            <span className="ml-auto max-w-[45%] truncate text-xs text-muted-foreground">{c.summary}</span>
          </Link>
        ))}
      </div>

      <div className="mb-3 mt-8 flex items-center justify-between">
        <h3 className="text-sm font-semibold">Clients</h3>
        <Link to="/playbooks/new" className="inline-flex items-center gap-1 text-xs text-primary hover:underline"><Plus className="h-3 w-3" /> New playbook</Link>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {d.recentClients.length === 0 && <div className="p-6 text-sm text-muted-foreground">No clients yet.</div>}
        {d.recentClients.map((c, i) => (
          <Link key={c.id} to={`/clients/${c.id}`}
            className={`flex items-center gap-3 px-5 py-3 transition-colors hover:bg-secondary ${i > 0 ? 'border-t border-border' : ''}`}>
            <span className="text-sm font-medium">{c.name}</span>
            {c.company && <span className="truncate text-xs text-muted-foreground">{c.company}</span>}
            <span className="ml-auto text-xs text-muted-foreground">{c.calls} calls</span>
          </Link>
        ))}
      </div>
    </div>
  )
}
