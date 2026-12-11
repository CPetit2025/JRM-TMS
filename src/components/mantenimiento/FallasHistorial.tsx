'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useFleetClassFilter } from '@/lib/fleet-class'

// Fallas y averías › historial: cerradas (por cierre de OT o liberación) y descartadas, que el backlog
// (vw_maintenance_backlog) ya no muestra. Solo lectura; se carga al abrirlo.
const supabase = createClient()
const DIAS = [90, 180, 365] as const
const LIMITE = 500

interface Cerrada {
  id: string; incident_code: string | null; reported_at: string; vehicle_plate: string; description: string; severity: string
  status: 'CERRADA' | 'DESCARTADA'; closed_at: string | null; discard_reason: string | null; diagnosis: string | null
  affected_system: string | null; work_order: { ot_code: string | null } | null
}
const fecha = (v: string | null) => v ? new Date(v).toLocaleDateString('es-PE', { timeZone: 'America/Lima' }) : '—'

export function FallasHistorial({ search }: { search: string }) {
  const [open, setOpen] = useState(false)
  const [dias, setDias] = useState<number>(180)
  const [rows, setRows] = useState<Cerrada[] | null>(null)
  const [error, setError] = useState('')
  const fc = useFleetClassFilter()

  useEffect(() => {
    if (!open) return
    let alive = true
    const desde = new Date(Date.now() - dias * 86400000).toISOString()
    supabase.from('maintenance_requests')
      .select('id, incident_code, reported_at, vehicle_plate, description, severity, status, closed_at, discard_reason, diagnosis, affected_system, work_order:maintenance_work_orders(ot_code)')
      .in('status', ['CERRADA', 'DESCARTADA']).gte('closed_at', desde).order('closed_at', { ascending: false }).limit(LIMITE)
      .then(({ data, error: e }) => {
        if (!alive) return
        if (e) { setError(e.message); setRows([]) } else { setError(''); setRows((data || []) as unknown as Cerrada[]) }
      })
    return () => { alive = false }
  }, [open, dias])

  const visibles = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (rows || []).filter(r => fc.byPlate(r.vehicle_plate) &&
      (!q || `${r.incident_code} ${r.vehicle_plate} ${r.description} ${r.affected_system || ''} ${r.work_order?.ot_code || ''}`.toLowerCase().includes(q)))
  }, [rows, fc, search])

  return (
    <div className="rounded-xl border bg-white">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold text-slate-800 hover:bg-slate-50">
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        Historial: fallas cerradas y descartadas
        {open && rows && <span className="text-xs font-normal text-slate-500">· {visibles.length} cerradas en los últimos {dias} días{rows.length >= LIMITE ? ` (se muestran las ${LIMITE} más recientes)` : ''}</span>}
      </button>
      {open && <div className="border-t">
        <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs text-slate-600">
          Periodo:
          {DIAS.map(d => <button key={d} type="button" onClick={() => { setRows(null); setDias(d) }}
            className={`rounded-md px-2 py-1 font-semibold ${dias === d ? 'bg-[#2E2B28] text-white' : 'hover:bg-slate-100'}`}>{d} días</button>)}
          <span className="text-slate-400">· usa la misma búsqueda y la clase de unidades de arriba</span>
        </div>
        {rows === null ? <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
          : error ? <p className="px-4 py-6 text-sm text-red-700">No se pudo cargar el historial: {error}</p>
          : visibles.length === 0 ? <p className="px-4 py-6 text-center text-sm text-slate-500">No hay fallas cerradas ni descartadas en este periodo.</p>
          : <div className="overflow-x-auto"><table className="w-full min-w-[960px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
              <th className="p-3">Código / fecha</th><th className="p-3">Unidad</th><th className="p-3">Descripción</th><th className="p-3">Criticidad</th>
              <th className="p-3">Resultado</th><th className="p-3">Cierre</th><th className="p-3">OT / motivo</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">{visibles.map(r => <tr key={r.id}>
              <td className="p-3"><div className="font-semibold text-slate-800">{r.incident_code || r.id.slice(0, 10)}</div><div className="text-xs text-slate-500">{fecha(r.reported_at)}</div></td>
              <td className="p-3 font-medium">{r.vehicle_plate}</td>
              <td className="max-w-[280px] p-3"><div className="line-clamp-2" title={r.description}>{r.description}</div>{r.diagnosis && <div className="mt-1 line-clamp-1 text-xs text-slate-500" title={r.diagnosis}>Diagnóstico: {r.diagnosis}</div>}</td>
              <td className="p-3 text-slate-600">{r.severity}</td>
              <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${r.status === 'CERRADA' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{r.status === 'CERRADA' ? 'Cerrada' : 'Descartada'}</span></td>
              <td className="p-3 text-slate-600">{fecha(r.closed_at)}</td>
              <td className="max-w-[240px] p-3 text-slate-600">{r.status === 'DESCARTADA' ? <span className="line-clamp-2" title={r.discard_reason || ''}>{r.discard_reason || '—'}</span> : (r.work_order?.ot_code ? `OT ${r.work_order.ot_code}` : 'Sin OT')}</td>
            </tr>)}</tbody>
          </table></div>}
      </div>}
    </div>
  )
}
