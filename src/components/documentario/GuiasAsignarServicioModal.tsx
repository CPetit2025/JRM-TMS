'use client'
import { useEffect, useRef, useState } from 'react'
import { Link2, Loader2, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { StatusBadge } from '@/components/ui/status-badge'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import type { ServicioDoc, ServiciosListado } from '@/lib/documentario/guias-types'
import { DOC_ESTADO_LABEL, DOC_ESTADO_TONO, asignarGuias, fechaPe } from '@/lib/documentario/guias-ui'

const campo = 'h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'

/** «Asignar a servicio» desde la pestaña Guías sin servicio: busca el servicio por número u OT y le asigna las guías. */
export function GuiasAsignarServicioModal({ guias, onClose, onDone }: { guias: { guia_key: string; guia: string }[]; onClose: () => void; onDone: () => void }) {
  const [texto, setTexto] = useState('')
  const [resultados, setResultados] = useState<ServicioDoc[] | null>(null)
  const [buscando, setBuscando] = useState(false)
  const [asignando, setAsignando] = useState<string | null>(null)
  const [error, setError] = useState('')
  const consulta = useRef(0)

  // Búsqueda con pausa: número de servicio, OT o cliente (sin rango de fechas)
  useEffect(() => {
    const q = texto.trim()
    if (q.length < 2) return
    const n = ++consulta.current
    const t = setTimeout(async () => {
      setBuscando(true)
      const { data, error: e } = await createClient().rpc('guias_doc_servicios', { p_filtros: { texto: q, limite: 20 } })
      if (n !== consulta.current) return
      if (e) { setError(`No se pudo buscar: ${errorMessage(e)}`); setResultados([]) }
      else { setError(''); setResultados((data as ServiciosListado | null)?.filas ?? []) }
      setBuscando(false)
    }, 350)
    return () => clearTimeout(t)
  }, [texto])

  const asignar = async (s: ServicioDoc) => {
    setAsignando(s.request_id); setError('')
    try {
      const r = await asignarGuias(createClient(), s.request_id, guias.map(g => g.guia))
      if (r.errores.length) setError(`No se asignaron: ${r.errores.join(' · ')}`)
      if (r.asignadas) { toast.success(`${r.asignadas} guía(s) asignadas al servicio ${s.request_number ?? ''}`); if (!r.errores.length) onDone() }
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo asignar') } finally { setAsignando(null) }
  }

  return <Modal isOpen onClose={onClose} title={guias.length === 1 ? `Asignar ${guias[0].guia} a un servicio` : `Asignar ${guias.length} guías a un servicio`} maxWidth="max-w-2xl"
    footer={<div className="flex justify-end"><button type="button" onClick={onClose} className="h-10 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Cerrar</button></div>}>
    <div className="space-y-3 text-sm">
      {guias.length > 1 && <p className="text-[#5E5954]">Guías: <span className="text-[#1F1D1B]">{guias.slice(0, 10).map(g => g.guia).join(', ')}{guias.length > 10 ? ` y ${guias.length - 10} más` : ''}</span></p>}
      <label className="block text-[13px] text-[#5E5954]">Buscar servicio (número de solicitud, OT o cliente)
        <span className="relative mt-1 block"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-[#8A847E]" />
          <input autoFocus value={texto} onChange={e => setTexto(e.target.value)} placeholder="Ej.: 16572 o ST-2026-0153" className={`${campo} pl-9`} /></span></label>
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
      {buscando && <p role="status" className="text-xs text-[#6B655F]"><Loader2 aria-hidden className="mr-1 inline h-3.5 w-3.5 animate-spin" />Buscando…</p>}
      {resultados && !buscando && !resultados.length && texto.trim().length >= 2 && <p className="text-xs text-[#6B655F]">Ningún servicio coincide.</p>}
      {!!resultados?.length && <ul className="divide-y divide-[#EFECE8] rounded-jrm border border-jrm-line" aria-label="Servicios encontrados">
        {resultados.map(s => <li key={s.request_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <div className="min-w-0">
            <p className="font-semibold text-[#1F1D1B]">{s.request_number ?? 'Servicio'}{s.ot && <span className="font-normal text-[#5E5954]"> · OT {s.ot}</span>} <span className="font-normal text-[#6B655F]">· {fechaPe(s.fecha)}</span></p>
            <p className="truncate text-xs text-[#5E5954]">{s.cliente ?? '—'}{s.guias.length ? ` · ${s.guias.length} guía(s): ${s.guias.map(g => g.guia).join(', ')}` : ' · sin guía'}</p>
          </div>
          <span className="flex items-center gap-2">
            <StatusBadge tone={DOC_ESTADO_TONO[s.doc_estado]}>{DOC_ESTADO_LABEL[s.doc_estado]}</StatusBadge>
            <button type="button" disabled={!!asignando} onClick={() => void asignar(s)} aria-label={`Asignar al servicio ${s.request_number ?? ''}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-jrm-navy px-3 text-xs font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
              {asignando === s.request_id ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Link2 aria-hidden className="h-3.5 w-3.5" />}Asignar</button>
          </span>
        </li>)}
      </ul>}
    </div>
  </Modal>
}
