'use client'
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { fechaHoraPe } from '@/lib/documentario/guias-ui'

type Resuelta = { id: number; resolution: string | null; note: string | null; resolved_at: string | null; resolvio: string | null
  request_number: string | null; request_type: string | null; delivery_address: string | null; dispatch_number: string | null; vehicle_plate: string | null }

/** Historial de solicitudes de viajes cerrados ya resueltas (consulta). */
export function CierresResueltos() {
  const [filas, setFilas] = useState<Resuelta[] | null>(null), [error, setError] = useState('')
  useEffect(() => {
    let vigente = true
    void createClient().rpc('transport_request_reviews_list', { p_status: 'RESUELTA' }).then(({ data, error: e }) => {
      if (!vigente) return
      if (e) setError(errorMessage(e)); else setFilas((data || []) as Resuelta[])
    })
    return () => { vigente = false }
  }, [])
  if (error) return <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>
  if (!filas) return <Loader2 aria-label="Cargando" className="mx-auto h-6 w-6 animate-spin text-[#8A847E]" />
  if (!filas.length) return <p className="rounded-jrm border border-jrm-line bg-white p-6 text-center text-sm text-[#6B655F]">Sin cierres resueltos visibles para su rol.</p>
  return <ul aria-label="Cierres resueltos" className="divide-y divide-[#EFECE8] rounded-jrm border border-jrm-line bg-white text-sm shadow-jrm-card">{filas.map(r => <li key={r.id} className="px-3 py-2">
    <p><b>{r.request_number}</b> · {r.request_type} · viaje {r.dispatch_number || '—'} · {r.vehicle_plate || '—'} <span className="text-[#6B655F]">{r.delivery_address}</span></p>
    <p className="text-[#5E5954]">{r.resolution?.toLowerCase()} por {r.resolvio || 'el sistema'} · {fechaHoraPe(r.resolved_at)} — {r.note}</p></li>)}</ul>
}
