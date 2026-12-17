'use client'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { INCIDENCIA_LABEL, type IncidenciaTipo } from '@/lib/documentario/guias-types'
import { guiaKey, limaHoy, rpcEscritura } from '@/lib/documentario/guias-ui'

const campo = 'h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'

/** Registrar una incidencia (lista del Excel) sobre una guía. Con `guia` fija se abre desde el panel de la guía. */
export function GuiasIncidenciaModal({ guia, onClose, onDone }: { guia?: { guia_key: string; guia: string } | null; onClose: () => void; onDone: () => void }) {
  const [texto, setTexto] = useState(guia?.guia ?? '')
  const [tipo, setTipo] = useState<IncidenciaTipo>('PICKING_CANTIDADES')
  const [detalle, setDetalle] = useState('')
  const [fecha, setFecha] = useState(limaHoy)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const guardar = async () => {
    const key = guia?.guia_key ?? guiaKey(texto)
    if (!key) { setError('Indique la guía.'); return }
    if (!detalle.trim()) { setError('Describa la incidencia.'); return }
    setGuardando(true); setError('')
    try {
      await rpcEscritura(createClient(), 'guias_doc_incidencia', {
        p_accion: 'registrar', p_datos: { guia_key: key, tipo, detalle: detalle.trim(), fecha_reporte: fecha },
      })
      toast.success('Incidencia registrada')
      onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar la incidencia') } finally { setGuardando(false) }
  }

  return <Modal isOpen onClose={guardando ? () => {} : onClose} title={guia ? `Registrar incidencia · ${guia.guia}` : 'Registrar incidencia'} maxWidth="max-w-lg"
    footer={<div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} disabled={guardando} className="h-10 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Cancelar</button>
      <button type="button" onClick={() => void guardar()} disabled={guardando} className="inline-flex h-10 items-center gap-2 rounded-md bg-jrm-navy px-4 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
        {guardando && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}Registrar</button>
    </div>}>
    <div className="space-y-4 text-sm">
      {!guia && <label className="block text-[13px] text-[#5E5954]">Guía (GR o Nota de Despacho)
        <input required value={texto} onChange={e => setTexto(e.target.value)} placeholder="T001-6531" className={`mt-1 block ${campo}`} />
        {texto && <span className="mt-1 block text-xs text-[#6B655F]">Se registrará en {guiaKey(texto)}</span>}</label>}
      <label className="block text-[13px] text-[#5E5954]">Tipo de incidencia
        <select value={tipo} onChange={e => setTipo(e.target.value as IncidenciaTipo)} className={`mt-1 block ${campo}`}>
          {(Object.keys(INCIDENCIA_LABEL) as IncidenciaTipo[]).map(t => <option key={t} value={t}>{INCIDENCIA_LABEL[t]}</option>)}</select></label>
      <label className="block text-[13px] text-[#5E5954]">Fecha del reporte
        <input type="date" value={fecha} max={limaHoy()} onChange={e => setFecha(e.target.value)} className={`mt-1 block ${campo}`} /></label>
      <label className="block text-[13px] text-[#5E5954]">Detalle
        <textarea required value={detalle} onChange={e => setDetalle(e.target.value)} rows={4} maxLength={1000}
          className="mt-1 block w-full rounded-md border border-[#C9C4BE] bg-white px-3 py-2 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]" /></label>
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}
