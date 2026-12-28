'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, PackageSearch, RefreshCw } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { PageHeader } from '@/components/ui/page-header'
import { DataTable } from '@/components/ui/data-table'
import { Cut } from '@/components/ui/cut'
import { ConfirmarContenido } from '@/components/despacho/ContenidoDespacho'
import { contentShort, namedComponents, type RequestContent } from '@/lib/request-content'

// Bandeja de Despacho: solicitudes con OT cuyo contenido (madre, subcontrato, error o garantía) falta confirmar.
type Scope = 'PENDIENTES' | 'ANTERIORES' | 'CONFIRMADOS'
type Row = {
  id: string; request_number: string; status: string; required_at: string | null; required_date: string | null; requester_name: string | null
  ot: string; client: string | null; delivery_address: string | null; delivery_district: string | null
  dispatch_number: string | null; plate: string | null; departure: string | null; wms: string | null; locked: string | null; content: RequestContent
}
type Board = { rows: Row[]; can_confirm: boolean; active: boolean }
const TABS: [Scope, string, string][] = [
  ['PENDIENTES', 'Por confirmar', 'No hay contenidos por confirmar.'],
  ['ANTERIORES', 'Anteriores (opcional)', 'No hay solicitudes abiertas de antes de esta regla.'],
  ['CONFIRMADOS', 'Confirmados (30 días)', 'No hay contenidos confirmados en los últimos 30 días.'],
]
const WMS: Record<string, string> = { PENDIENTE: 'Pendiente', EN_PICKING: 'En picking', EN_AUDITORIA: 'En auditoría', OBSERVADO: 'Observado', LIBERADO: 'Liberado', PAUSADO: 'Pausado', CANCELADO: 'Cancelado' }
const at = (v: string | null) => v ? new Date(v).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
const day = (v: string | null) => v ? `${v.slice(8, 10)}/${v.slice(5, 7)} · sin hora` : '—'
const soon = (r: Row, now: number) => { const v = r.departure || r.required_at; return v ? new Date(v).getTime() - now < 24 * 3600e3 : false }

export default function ContenidoPage() {
  const db = useMemo(() => createClient(), [])
  const [scope, setScope] = useState<Scope>('PENDIENTES')
  const [board, setBoard] = useState<{ scope: Scope; now: number } & Board | null>(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const load = useCallback(async (s: Scope) => {
    const { data, error: e } = await db.rpc('request_content_board', { p_scope: s })
    if (e || !data?.success) { setError(data?.error || e?.message || 'No se pudo cargar la lista'); return }
    setError(''); setBoard({ ...(data as Board), scope: s, now: Date.now() })
  }, [db])
  useEffect(() => {
    const first = window.setTimeout(() => void load(scope), 0)
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(scope) }, 60000)
    return () => { window.clearTimeout(first); window.clearInterval(timer) }
  }, [load, scope])

  const current = board?.scope === scope ? board : null
  const rows = (current?.rows || []).filter(r => [r.request_number, r.ot, r.client, r.delivery_address, r.delivery_district, r.dispatch_number, r.plate, ...r.content.components.map(c => c.code)].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const head = ['Solicitud', 'OT madre', 'Cliente', 'Distrito', 'Atención', 'Ruta', 'Unidad', 'Salida', 'Almacén', ...(scope === 'CONFIRMADOS' ? ['Contenido', 'Confirmado por', 'Fecha'] : ['Registró']), 'Acciones']

  return <div className="space-y-4">
    <PageHeader title="Contenido por confirmar" description="Transporte registra la OT madre. Despacho confirma si sale la madre, un subcontrato, un error o una garantía. El almacén recibe la solicitud después de confirmar." />
    {current && !current.active && scope === 'PENDIENTES' && <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">La confirmación obligatoria aún no está activada. Mientras tanto puede confirmar las solicitudes de «Anteriores».</p>}
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <div role="tablist" className="flex flex-wrap gap-1">{TABS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={scope === key} onClick={() => setScope(key)}
          className={`h-9 rounded-lg px-3 text-sm font-semibold ${scope === key ? 'bg-[#1F1D1B] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{label}{board?.scope === key ? ` (${board.rows.length})` : ''}</button>)}</div>
        <input type="search" aria-label="Buscar" value={search} onChange={e => setSearch(e.target.value)} placeholder="Solicitud, OT, cliente, ruta o placa" className="ml-auto h-9 w-52 rounded-lg border border-slate-300 px-2.5 text-sm" />
        <button type="button" onClick={() => void load(scope)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 text-sm"><RefreshCw className="h-4 w-4" />Actualizar</button>
      </div>
      {error && <p role="alert" className="m-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="overflow-x-auto"><DataTable dense className="w-full min-w-[1080px] whitespace-nowrap text-left text-xs">
        <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr>{head.map(h => <th key={h} className={`px-3 py-2 ${h === 'Acciones' ? 'sticky right-0 bg-slate-50 text-right' : ''}`}>{h}</th>)}</tr></thead>
        <tbody className="divide-y">
          {!current ? <tr><td colSpan={head.length} className="p-8 text-center text-slate-500">{error ? 'Sin datos' : <><Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />Cargando…</>}</td></tr>
            : !rows.length ? <tr><td colSpan={head.length} className="p-8 text-center text-slate-500">{search ? 'Nada coincide con la búsqueda.' : TABS.find(t => t[0] === scope)![2]}</td></tr>
            : rows.map(r => <tr key={r.id} className="group hover:bg-slate-50">
              <td className="px-3 py-2 font-semibold text-[#1F1D1B]">{r.request_number}</td>
              <td className="px-3 py-2 font-semibold">{r.ot}</td>
              <td className="px-3 py-2"><Cut max="max-w-52">{r.client || '—'}</Cut></td>
              <td className="px-3 py-2"><Cut max="max-w-36" title={r.delivery_address || undefined}>{r.delivery_district || '—'}</Cut></td>
              <td className="px-3 py-2">{r.required_at ? at(r.required_at) : day(r.required_date)}</td>
              <td className="px-3 py-2">{r.dispatch_number || 'Sin ruta'}</td>
              <td className="px-3 py-2">{r.plate && r.plate !== 'EXTERNO' ? r.plate : '—'}</td>
              <td className={`px-3 py-2 ${scope === 'PENDIENTES' && soon(r, current.now) ? 'font-semibold text-red-700' : ''}`}>{at(r.departure)}</td>
              <td className="px-3 py-2">{r.wms ? WMS[r.wms] || r.wms : '—'}</td>
              {scope === 'CONFIRMADOS' ? <>
                <td className="px-3 py-2 font-semibold"><Cut max="max-w-56" title={namedComponents(r.content.components).map(c => c.code).join(' · ')}>{contentShort(r.content.components)}</Cut></td>
                <td className="px-3 py-2">{r.content.confirmed_by}</td><td className="px-3 py-2">{at(r.content.confirmed_at)}</td>
              </> : <td className="px-3 py-2">{r.requester_name || '—'}</td>}
              <td className="sticky right-0 bg-white px-3 py-2 text-right group-hover:bg-slate-50"><button type="button" onClick={() => setOpen(r.id)}
                className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold ${current.can_confirm && scope !== 'CONFIRMADOS' ? 'bg-[#1F1D1B] text-white' : 'border border-slate-300 text-[#1F1D1B]'}`}><PackageSearch className="h-3.5 w-3.5" />{!current.can_confirm ? 'Ver' : scope === 'CONFIRMADOS' ? r.locked ? 'Ver' : 'Cambiar' : 'Confirmar'}</button></td>
            </tr>)}
        </tbody>
      </DataTable></div>
    </section>
    <ConfirmarContenido requestId={open} onClose={() => setOpen(null)} onSaved={() => void load(scope)} />
  </div>
}
