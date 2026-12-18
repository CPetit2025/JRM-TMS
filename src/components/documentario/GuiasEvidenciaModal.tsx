'use client'
import { useState } from 'react'
import { FileText, Info, Loader2, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { OdometroRequeridoError, subirDocumentoCierre } from '@/lib/documentos/subir-documento-cierre'
import type { ServicioDoc, ServicioGuia } from '@/lib/documentario/guias-types'

const MAX_MB = 10, MAX_ARCHIVOS = 5
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp'
const campo = 'h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'

/** «Subir guía firmada»: EVIDENCIA de entrega (foto/PDF de la guía firmada), por el mismo circuito que Documentos de
 *  Despacho (settlement_upload_document): la GR queda por validar por el Supervisor de Transporte y la Nota de Despacho
 *  se registra; ambas cuentan para el cierre documentario. No marca el retorno del cargo físico. */
export function GuiasEvidenciaModal({ servicio, guia, onClose, onDone }: {
  servicio: Pick<ServicioDoc, 'request_id' | 'request_number' | 'dispatch_id' | 'cliente'>; guia: ServicioGuia; onClose: () => void; onDone: () => void
}) {
  const [archivos, setArchivos] = useState<File[]>([])
  const [odometro, setOdometro] = useState('')
  const [pideOdometro, setPideOdometro] = useState(false)
  const [subiendo, setSubiendo] = useState(false)
  const [error, setError] = useState('')
  const nota = guia.evidencia.subir.kind === 'NOTA'
  const nombre = nota ? 'Nota de Despacho firmada' : 'Guía de remisión firmada'

  const elegir = (lista: FileList | null) => {
    const nuevos = Array.from(lista ?? [])
    const grande = nuevos.find(f => f.size > MAX_MB * 1048576)
    if (grande) { setError(`${grande.name} supera ${MAX_MB} MB.`); return }
    setError(''); setArchivos(a => [...a, ...nuevos].slice(0, MAX_ARCHIVOS))
  }

  const subir = async () => {
    if (!servicio.dispatch_id || !archivos.length) return
    const km = odometro ? Number(odometro.replace(',', '.')) : undefined
    if (pideOdometro && !(km && km > 0)) { setError('Indique el odómetro en el cliente (km).'); return }
    setSubiendo(true); setError('')
    try {
      await subirDocumentoCierre(createClient(), {
        dispatchId: servicio.dispatch_id, requestId: servicio.request_id, kind: nota ? 'NOTA' : 'GUIA', number: guia.guia_key, files: archivos,
        odometer: nota ? undefined : km, carpeta: nota ? `guias-evidencia/${guia.guia_key.replace(/[^\w.-]+/g, '_')}` : undefined,
      })
      toast.success(nota ? `Nota ${guia.guia} firmada registrada` : `Guía ${guia.guia} firmada cargada: pasa a validación del Supervisor de Transporte`)
      onDone()
    } catch (e) {
      if (e instanceof OdometroRequeridoError) setPideOdometro(true)
      setError(errorMessage(e))
    } finally { setSubiendo(false) }
  }

  return <Modal isOpen onClose={subiendo ? () => {} : onClose} title={`Subir guía firmada · ${guia.guia}`} maxWidth="max-w-lg"
    footer={<div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} disabled={subiendo} className="h-10 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Cancelar</button>
      <button type="button" onClick={() => void subir()} disabled={subiendo || !archivos.length} className="inline-flex h-10 items-center gap-2 rounded-md bg-jrm-navy px-4 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
        {subiendo ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Upload aria-hidden className="h-4 w-4" />}Subir</button>
    </div>}>
    <div className="space-y-4 text-sm">
      <p className="text-[#5E5954]">{nombre} <b className="text-[#1F1D1B]">{guia.guia}</b> · servicio {servicio.request_number ?? '—'}{servicio.cliente ? ` · ${servicio.cliente}` : ''}.</p>
      <p className="flex gap-2 rounded-md bg-[#E3ECF5] px-3 py-2 text-xs text-[#1F4A73]"><Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Es la <b>evidencia de entrega</b>: se registra igual que en Documentos de Despacho y cuenta para el cierre documentario
          {nota ? '.' : ' cuando el Supervisor de Transporte la valida.'} No marca el retorno del cargo físico: eso se registra con «Marcar retornada».</span></p>
      <div>
        <label className="block text-[13px] text-[#5E5954]">Foto o PDF de la guía firmada · hasta {MAX_ARCHIVOS} archivos de {MAX_MB} MB
          <input type="file" multiple accept={ACCEPT} disabled={subiendo || archivos.length >= MAX_ARCHIVOS} onChange={e => { elegir(e.target.files); e.target.value = '' }}
            className="mt-1 block w-full text-sm file:mr-3 file:h-10 file:rounded-md file:border file:border-[#C9C4BE] file:bg-white file:px-3 file:text-sm file:font-semibold file:text-[#1F1D1B]" /></label>
        {archivos.length > 0 && <ul className="mt-2 space-y-1 text-xs" aria-label="Archivos elegidos">{archivos.map(f => <li key={f.name + f.size} className="flex items-center gap-2">
          <FileText aria-hidden className="h-3.5 w-3.5 text-[#6B655F]" /><span className="flex-1 truncate">{f.name}</span>
          <button type="button" disabled={subiendo} onClick={() => setArchivos(a => a.filter(x => x !== f))} aria-label={`Quitar ${f.name}`} className="text-[#6B655F] hover:text-[#8C1D18]"><Trash2 aria-hidden className="h-3.5 w-3.5" /></button></li>)}</ul>}
      </div>
      {pideOdometro && !nota && <label className="block text-[13px] text-[#5E5954]">Odómetro en el cliente (km)
        <input inputMode="decimal" value={odometro} onChange={e => setOdometro(e.target.value.replace(/[^0-9.,]/g, ''))} placeholder="Ej.: 125520" className={`mt-1 block ${campo}`} />
        <span className="mt-1 block text-xs text-[#6B655F]">Unidad propia: el conductor no lo registró y el GPS no permite calcularlo.</span></label>}
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}
