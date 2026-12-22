'use client'
import { useState } from 'react'
import { FileText, Loader2, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { subirDocumentoCierre } from '@/lib/documentos/subir-documento-cierre'
import type { PendienteDoc } from '@/lib/documentario/pendientes'

const campo = 'mt-1 block h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'
const secundario = 'h-10 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]'
const primario = 'inline-flex h-10 items-center gap-2 rounded-md bg-jrm-navy px-4 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50'
const nombre = (f: PendienteDoc) => f.ot ? `OT ${f.ot}` : f.solicitud || 'servicio'
const MAX_MB = 10, MAX_ARCHIVOS = 5

/** Packing List de un servicio ya cerrado: mismo circuito que Documentos de Despacho (settlement_upload_document). */
export function PackingPendienteModal({ fila, onClose, onDone }: { fila: PendienteDoc; onClose: () => void; onDone: () => void }) {
  const [archivos, setArchivos] = useState<File[]>([]), [subiendo, setSubiendo] = useState(false), [error, setError] = useState('')
  const elegir = (lista: FileList | null) => {
    const nuevos = Array.from(lista ?? []), grande = nuevos.find(f => f.size > MAX_MB * 1048576)
    if (grande) { setError(`${grande.name} supera ${MAX_MB} MB.`); return }
    setError(''); setArchivos(a => [...a, ...nuevos].slice(0, MAX_ARCHIVOS))
  }
  const subir = async () => {
    setSubiendo(true); setError('')
    try {
      await subirDocumentoCierre(createClient(), { dispatchId: fila.dispatch_id, requestId: fila.request_id, kind: 'PACKING', number: '', files: archivos })
      toast.success(`Packing List de ${nombre(fila)} cargado`); onDone()
    } catch (e) { setError(errorMessage(e)) } finally { setSubiendo(false) }
  }
  return <Modal isOpen onClose={subiendo ? () => {} : onClose} title={`Adjuntar Packing List · ${nombre(fila)}`} maxWidth="max-w-lg"
    footer={<div className="flex justify-end gap-2"><button type="button" onClick={onClose} disabled={subiendo} className={secundario}>Cancelar</button>
      <button type="button" onClick={() => void subir()} disabled={subiendo || !archivos.length} className={primario}>{subiendo ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Upload aria-hidden className="h-4 w-4" />}Adjuntar</button></div>}>
    <div className="space-y-4 text-sm">
      <p className="text-[#5E5954]">{fila.cliente} · {fila.solicitud} · viaje {fila.viaje}</p>
      <label className="block text-[13px] text-[#5E5954]">Packing List firmado (PDF, foto o Excel; hasta {MAX_ARCHIVOS} archivos de {MAX_MB} MB)
        <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls" disabled={archivos.length >= MAX_ARCHIVOS} onChange={e => { elegir(e.target.files); e.target.value = '' }} className="mt-1 block w-full text-sm" /></label>
      {archivos.length > 0 && <ul className="divide-y divide-[#EFECE8] rounded-md border border-jrm-line">{archivos.map((f, i) => <li key={`${f.name}-${i}`} className="flex items-center gap-2 px-3 py-2">
        <FileText aria-hidden className="h-4 w-4 text-[#8A847E]" /><span className="min-w-0 flex-1 truncate">{f.name}</span>
        <button type="button" aria-label={`Quitar ${f.name}`} disabled={subiendo} onClick={() => setArchivos(a => a.filter((_, j) => j !== i))} className="grid h-8 w-8 place-items-center rounded-md hover:bg-[#F5F4F2]"><Trash2 aria-hidden className="h-4 w-4" /></button></li>)}</ul>}
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}

export const CAUSAS: Record<string, string> = { CLIENTE: 'Cliente', ALMACEN_SIN_STOCK: 'Almacén sin stock', PRODUCCION: 'Producción', SIN_UNIDAD: 'Sin unidad', SIN_CONDUCTOR: 'Sin conductor', VIA_CLIMA: 'Vía o clima', DOCUMENTOS: 'Documentos', OTRO: 'Otro' }
type Resolucion = 'ENTREGADA' | 'REPROGRAMADA' | 'ANULADA'
const RES: Record<Resolucion, string> = { ENTREGADA: 'Entregada', REPROGRAMADA: 'Reprogramar', ANULADA: 'Anular' }

/** Solicitud de un viaje cerrado sin entrega registrada: el Supervisor de Transporte define cómo queda
 *  (transport_request_review_resolve). «Entregada» exige la guía firmada validada. */
export function ResolverCierreModal({ fila, onClose, onDone }: { fila: PendienteDoc; onClose: () => void; onDone: () => void }) {
  const validada = fila.conformidad === 'VALIDADA'
  const [res, setRes] = useState<Resolucion>(validada ? 'ENTREGADA' : 'REPROGRAMADA')
  const [motivo, setMotivo] = useState(''), [fecha, setFecha] = useState(''), [causa, setCausa] = useState('CLIENTE')
  const [guardando, setGuardando] = useState(false), [error, setError] = useState('')
  const guardar = async () => {
    if (motivo.trim().length < 10) { setError('Escriba el motivo (mínimo 10 caracteres).'); return }
    if (res === 'REPROGRAMADA' && !fecha) { setError('Indique la nueva fecha y hora de atención.'); return }
    setGuardando(true); setError('')
    const { error: e } = await createClient().rpc('transport_request_review_resolve', { p_id: fila.revision_id, p_resolution: res, p_note: motivo.trim(),
      p_required_at: res === 'REPROGRAMADA' ? new Date(`${fecha}:00-05:00`).toISOString() : null, p_causa: res === 'REPROGRAMADA' ? causa : null })
    setGuardando(false)
    if (e) { setError(errorMessage(e)); return }
    toast.success(res === 'ENTREGADA' ? 'Solicitud entregada' : res === 'REPROGRAMADA' ? 'Solicitud reprogramada: vuelve a Despacho' : 'Solicitud anulada'); onDone()
  }
  return <Modal isOpen onClose={guardando ? () => {} : onClose} title={`Resolver cierre · ${nombre(fila)}`} maxWidth="max-w-lg"
    footer={<div className="flex justify-end gap-2"><button type="button" onClick={onClose} disabled={guardando} className={secundario}>Cancelar</button>
      <button type="button" onClick={() => void guardar()} disabled={guardando} className={primario}>{guardando && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}Confirmar</button></div>}>
    <div className="space-y-4 text-sm">
      <p className="text-[#5E5954]">{fila.cliente} · {fila.solicitud} · viaje {fila.viaje}. El viaje cerró sin entrega registrada.</p>
      <fieldset><legend className="mb-1 text-[13px] text-[#5E5954]">¿Cómo queda la solicitud?</legend>
        <div className="flex flex-wrap gap-2">{(Object.keys(RES) as Resolucion[]).filter(k => k !== 'ENTREGADA' || validada).map(k => <label key={k} className={`flex h-10 cursor-pointer items-center gap-2 rounded-md border px-3 font-semibold ${res === k ? 'border-[#1F1D1B] bg-[#F3F1EE]' : 'border-[#C9C4BE] bg-white'}`}>
          <input type="radio" name="resolucion" checked={res === k} onChange={() => setRes(k)} />{RES[k]}</label>)}</div>
        {!validada && <p className="mt-1.5 text-xs text-[#6B655F]">Si sí se entregó, no la resuelva aquí: suba la guía firmada y valídela; la solicitud queda entregada sola.</p>}</fieldset>
      {res === 'REPROGRAMADA' && <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[13px] text-[#5E5954]">Nueva fecha y hora<input type="datetime-local" value={fecha} onChange={e => setFecha(e.target.value)} className={campo} /></label>
        <label className="text-[13px] text-[#5E5954]">Causa<select value={causa} onChange={e => setCausa(e.target.value)} className={campo}>{Object.entries(CAUSAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>}
      <label className="block text-[13px] text-[#5E5954]">Motivo<input value={motivo} maxLength={500} onChange={e => setMotivo(e.target.value)} placeholder="Al menos 10 caracteres" className={campo} /></label>
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}
