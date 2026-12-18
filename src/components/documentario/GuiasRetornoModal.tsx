'use client'
import { useState } from 'react'
import { Loader2, Paperclip, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import type { GuiaDoc } from '@/lib/documentario/guias-types'
import { CARGO_ACCEPT, CARGO_MAX_MB, carpetaCargo, fechaPe, limaHoy, quitarCargo, rpcEscritura, subirCargo } from '@/lib/documentario/guias-ui'

const campo = 'h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'

/** Retorno documentario = el cargo FÍSICO que llega a la oficina (fuente ASISTENTE): fecha, observación y escaneo
 *  opcional. No es la evidencia de entrega (foto de la guía firmada que sube el conductor o «Subir guía firmada»). */
/** Datos mínimos de cada guía (sirve desde la tabla de guías y desde la fila del servicio). */
export type GuiaRetornable = Pick<GuiaDoc, 'guia_key' | 'guia' | 'fecha' | 'cliente' | 'dispatch_id'>

export function GuiasRetornoModal({ guias, onClose, onDone }: { guias: GuiaRetornable[]; onClose: () => void; onDone: () => void }) {
  const [fecha, setFecha] = useState(limaHoy)
  const [obs, setObs] = useState('')
  const [archivo, setArchivo] = useState<File | null>(null)
  const [estado, setEstado] = useState<'RETORNADA' | 'NO_APLICA' | 'PENDIENTE'>('RETORNADA')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const hoy = limaHoy()
  // Un mismo archivo solo se adjunta si todas las guías son del mismo despacho (o ninguna tiene despacho)
  const adjuntable = !!carpetaCargo(guias)
  const minFecha = guias.map(g => g.fecha).filter(Boolean).sort()[0] ?? undefined

  const guardar = async () => {
    if (estado === 'RETORNADA' && !fecha) { setError('Indique la fecha de retorno.'); return }
    setGuardando(true); setError('')
    const supabase = createClient()
    let ruta: string | null = null
    try {
      if (archivo && adjuntable && estado === 'RETORNADA') ruta = await subirCargo(supabase, archivo, guias)
      const r = await rpcEscritura<{ actualizadas?: number }>(supabase, 'guias_doc_retorno', {
        p_guia_keys: guias.map(g => g.guia_key), p_estado: estado, p_fecha: estado === 'RETORNADA' ? fecha : null,
        p_archivo: ruta, p_obs: obs.trim() || null,
      })
      toast.success(`${r.actualizadas ?? guias.length} guía(s) actualizadas`)
      onDone()
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'No se pudo registrar el retorno'
      if (ruta && !(await quitarCargo(supabase, ruta))) setError(`${msg}. El archivo subido no se pudo borrar y quedó en Storage (${ruta}); avise al administrador.`)
      else setError(msg)
    } finally { setGuardando(false) }
  }

  const titulo = guias.length === 1 ? `Cargo físico · ${guias[0].guia}` : `Cargo físico de ${guias.length} guías`
  return <Modal isOpen onClose={guardando ? () => {} : onClose} title={titulo} maxWidth="max-w-lg"
    footer={<div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} disabled={guardando} className="h-10 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Cancelar</button>
      <button type="button" onClick={() => void guardar()} disabled={guardando} className="inline-flex h-10 items-center gap-2 rounded-md bg-jrm-navy px-4 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
        {guardando && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}Guardar</button>
    </div>}>
    <div className="space-y-4 text-sm">
      <p className="text-[#5E5954]">{guias.length === 1
        ? <>Guía <b className="text-[#1F1D1B]">{guias[0].guia}</b> del {fechaPe(guias[0].fecha)}{guias[0].cliente ? ` · ${guias[0].cliente}` : ''}.</>
        : <>Se aplicará a: <span className="text-[#1F1D1B]">{guias.slice(0, 8).map(g => g.guia).join(', ')}{guias.length > 8 ? ` y ${guias.length - 8} más` : ''}</span>.</>}</p>
      <p className="rounded-md bg-[#F5F4F2] px-3 py-2 text-xs text-[#5E5954]">Registre aquí la llegada del <b>cargo físico</b> a la oficina. La foto de la guía firmada (del conductor o «Subir guía firmada») es la evidencia de entrega y no marca el retorno.</p>
      <fieldset className="space-y-1">
        <legend className="text-[13px] text-[#5E5954]">Estado del cargo físico</legend>
        <div className="flex flex-wrap gap-1 rounded-lg bg-[#EFECE8] p-1" role="radiogroup" aria-label="Estado del cargo físico">
          {([['RETORNADA', 'Cargo físico recibido en oficina'], ['NO_APLICA', 'No aplica'], ['PENDIENTE', 'Volver a pendiente']] as const).map(([v, l]) =>
            <button key={v} type="button" role="radio" aria-checked={estado === v} onClick={() => setEstado(v)}
              className={`min-h-9 flex-1 rounded-md px-3 font-semibold ${estado === v ? 'bg-white text-jrm-navy shadow-sm' : 'text-[#5E5954] hover:text-jrm-navy'}`}>
              {v === 'PENDIENTE' && <Undo2 aria-hidden className="mr-1 inline h-3.5 w-3.5" />}{l}</button>)}
        </div>
      </fieldset>
      {estado === 'RETORNADA' && <>
        <label className="block text-[13px] text-[#5E5954]">Fecha en que el cargo físico llegó a la oficina
          <input type="date" required value={fecha} min={minFecha} max={hoy} onChange={e => setFecha(e.target.value)} className={`mt-1 block ${campo}`} /></label>
        {adjuntable ? <div>
          <label className="block text-[13px] text-[#5E5954]">Escaneo del cargo físico (foto o PDF, opcional)
            <input type="file" accept={CARGO_ACCEPT} onChange={e => setArchivo(e.target.files?.[0] ?? null)}
              className="mt-1 block w-full text-sm file:mr-3 file:h-10 file:rounded-md file:border file:border-[#C9C4BE] file:bg-white file:px-3 file:text-sm file:font-semibold file:text-[#1F1D1B]" /></label>
          <p className="mt-1 text-xs text-[#6B655F]">{archivo ? <><Paperclip aria-hidden className="mr-1 inline h-3.5 w-3.5" />{archivo.name}</> : `JPG, PNG, WEBP o PDF hasta ${CARGO_MAX_MB} MB.`}
            {guias.length > 1 && ' El mismo archivo queda asociado a todas las guías seleccionadas.'}</p>
        </div> : <p className="rounded-md bg-[#F5F4F2] px-3 py-2 text-xs text-[#5E5954]">Las guías seleccionadas son de despachos distintos: se registra el retorno sin archivo. Para adjuntar el cargo, márquelas guía por guía (o por despacho).</p>}
      </>}
      <label className="block text-[13px] text-[#5E5954]">Observación
        <textarea value={obs} onChange={e => setObs(e.target.value)} rows={3} maxLength={500} placeholder="Ej.: cargo físico llegó por courier, sello del cliente…"
          className="mt-1 block w-full rounded-md border border-[#C9C4BE] bg-white px-3 py-2 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]" /></label>
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}
