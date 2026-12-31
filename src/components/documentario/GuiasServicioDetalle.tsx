'use client'
import { useState } from 'react'
import { ExternalLink, Eye, FileText, Info, Link2, Loader2, Mail, Pencil, Plus, TriangleAlert, Undo2, Unlink, Upload } from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'
import { StatusBadge } from '@/components/ui/status-badge'
import { createClient } from '@/lib/supabase/client'
import type { GuiaEvidencia, ServicioDoc, ServicioGuia } from '@/lib/documentario/guias-types'
import {
  DOC_ESTADO_LABEL, DOC_ESTADO_TONO, EVIDENCIA_LABEL, EVIDENCIA_TONO, EXTERNA_LABEL, asignarGuias, diasTexto, guiasAdmitidas, documentosHref, fechaPe, fmtTn, puntoRetorno, retornoChip,
  rpcEscritura, separarGuias, tn, urlCargo, urlEvidencia,
} from '@/lib/documentario/guias-ui'
import { pendientesHref } from '@/lib/documentario/pendientes'

const boton = 'inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-[#C9C4BE] bg-white px-2.5 text-xs font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50'

/** Panel desplegable de un servicio: sus guías (retorno, incidencia, cargo, editar, quitar), asignar guías y la
 *  documentación faltante. Todo sin salir de la pantalla; tras cada acción la fila se vuelve a consultar. */
export function GuiasServicioDetalle({ servicio: s, canWrite, onChanged, onRetorno, onIncidencia, onEditar, onEvidencia }: {
  servicio: ServicioDoc; canWrite: boolean; onChanged: () => void
  onRetorno: (g: ServicioGuia) => void; onIncidencia: (g: ServicioGuia) => void; onEditar: (g: ServicioGuia) => void
  /** Sin él (Guías y retorno), la guía firmada se sube desde la lista de Pendientes. */
  onEvidencia?: (g: ServicioGuia) => void
}) {
  const [texto, setTexto] = useState('')
  const [asignando, setAsignando] = useState<string | null>(null)
  const [errores, setErrores] = useState<string[]>([])
  const [quitar, setQuitar] = useState<string | null>(null)
  const [quitando, setQuitando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const recojo = s.tipo_servicio === 'RECOJO', admite = guiasAdmitidas(s.tipo_servicio)
  const sinProgramar = s.doc_estado === 'SIN_PROGRAMAR' || !s.dispatch_id

  const asignar = async (guias: string[], clave: string) => {
    if (!guias.length) { setErrores(['Escriba al menos un número de guía.']); return }
    setAsignando(clave); setErrores([])
    try {
      const r = await asignarGuias(createClient(), s.request_id, guias)
      setErrores(r.errores)
      if (r.asignadas) { toast.success(`${r.asignadas} guía(s) asignadas`); if (clave === 'texto') setTexto(''); onChanged() }
    } catch (e) { setErrores([e instanceof Error ? e.message : 'No se pudo asignar']) } finally { setAsignando(null) }
  }

  const desasignar = async (g: ServicioGuia) => {
    setQuitando(true)
    try { await rpcEscritura(createClient(), 'guias_doc_desasignar', { p_request: s.request_id, p_guia_key: g.guia_key }); toast.success(`Guía ${g.guia} quitada del servicio`); setQuitar(null); onChanged() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo quitar la guía') } finally { setQuitando(false) }
  }

  // Mismo correo que sale solo al completarse (Guías y retorno → Envíos); sirve también para reenviar
  const enviarCorreo = async () => {
    setEnviando(true)
    try {
      const r = await rpcEscritura<{ modo?: string; para?: string[] }>(createClient(), 'correo_doc_enviar', { p_request: s.request_id })
      toast.success(r.modo === 'SIMULACION' ? 'En cola en modo simulación: no saldrá ningún correo' : `En cola: saldrá en unos minutos a ${(r.para ?? []).join(', ')}`)
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo enviar') } finally { setEnviando(false) }
  }

  const verCargo = async (ref: string) => {
    const url = await urlCargo(createClient(), ref)
    if (url) window.open(url, '_blank', 'noopener'); else toast.error('No se pudo abrir el cargo')
  }
  const verEvidencia = async (a: GuiaEvidencia['archivos'][number]) => {
    const url = await urlEvidencia(createClient(), a)
    if (url) window.open(url, '_blank', 'noopener'); else toast.error('No se pudo abrir la evidencia')
  }
  const faltaEnDocumentos = s.faltantes_items.some(m => m.donde === 'DOCUMENTOS')

  return <div className="grid gap-4 bg-[#FAF9F7] p-3 text-xs lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
    <section aria-label="Guías del servicio" className="min-w-0 space-y-2">
      <h3 className="text-sm font-bold text-[#1F1D1B]">Guías del servicio</h3>
      {!s.guias.length ? <p className="rounded-md border border-dashed border-[#C9C4BE] bg-white px-3 py-2 text-[#6B655F]">Este servicio aún no tiene guías asignadas.</p>
        : <ul className="divide-y divide-[#EFECE8] rounded-md border border-jrm-line bg-white">{s.guias.map(g => {
          const chip = retornoChip(g), ev = g.evidencia
          return <li key={g.guia_key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
            <span className="flex min-w-40 items-center gap-2 font-semibold text-[#1F1D1B]"><span aria-hidden className={`h-2.5 w-2.5 rounded-full ${puntoRetorno(g)}`} />{g.guia}
              <span className="rounded bg-[#EFECE8] px-1 text-[10px] font-semibold text-[#45413D]">{g.tipo}</span>
              {g.externa && <span className="rounded bg-[#E3ECF5] px-1 text-[10px] font-semibold text-[#1F4A73]" title="JRM no controla el retorno de esta guía">{EXTERNA_LABEL[g.externa]}</span>}</span>
            <span className="text-[#5E5954]">{fechaPe(g.fecha)}{g.peso_kg != null && ` · ${fmtTn(tn(g.peso_kg))} t`}</span>
            <span className="flex items-center gap-1.5" title="Evidencia de entrega: foto o PDF de la guía firmada (Documentos de Despacho)">
              <span className="text-[#6B655F]">Evidencia</span><StatusBadge tone={EVIDENCIA_TONO[ev.estado]}>{EVIDENCIA_LABEL[ev.estado]}</StatusBadge>
              {ev.fecha && ev.estado !== 'SIN_EVIDENCIA' && <span className="text-[#6B655F]">{fechaPe(ev.fecha)}</span>}</span>
            <span className="flex items-center gap-1.5" title="Retorno documentario: el cargo físico recibido en la oficina">
              <span className="text-[#6B655F]">Cargo físico</span><StatusBadge tone={chip.tone}>{chip.label}</StatusBadge>
              {g.retorno_estado === 'PENDIENTE' && <span className="text-[#6B655F]">{diasTexto(g.dias_sin_retorno)}</span>}
              {g.retorno_estado === 'RETORNADA' && g.retorno_fecha && <span className="text-[#6B655F]">{fechaPe(g.retorno_fecha)}</span>}</span>
            {g.incidencias_abiertas > 0 && <span className="inline-flex items-center gap-1 text-[#A85A1E]"><TriangleAlert aria-hidden className="h-3.5 w-3.5" />{g.incidencias_abiertas} incidencia(s)</span>}
            <span className="ml-auto flex flex-wrap items-center gap-1.5">
              {quitar === g.guia_key ? <>
                <span className="font-semibold text-[#8C1D18]" id={`quitar-${g.guia_key}`}>¿Quitar {g.guia} del servicio?{ev.estado !== 'SIN_EVIDENCIA' && ev.estado !== 'NO_APLICA' && ' La entrega también dejará de mostrar este número; las fotos se conservan.'}</span>
                <button type="button" disabled={quitando} onClick={() => void desasignar(g)} aria-describedby={`quitar-${g.guia_key}`} className={`${boton} border-[#B3261E] text-[#8C1D18]`}>{quitando && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}Sí, quitar</button>
                <button type="button" disabled={quitando} onClick={() => setQuitar(null)} className={boton}>No</button>
              </> : <>
                {canWrite && ev.subir.permitido && (onEvidencia
                  ? <button type="button" onClick={() => onEvidencia(g)} className={boton}><Upload aria-hidden className="h-3.5 w-3.5" />Subir guía firmada</button>
                  : <Link href={pendientesHref(s.request_id)} className={boton}><Upload aria-hidden className="h-3.5 w-3.5" />Subir en Pendientes</Link>)}
                {ev.archivos.map((a, i) => <button key={a.path} type="button" onClick={() => void verEvidencia(a)} className={boton}
                  aria-label={`Ver la evidencia de ${g.guia}${ev.archivos.length > 1 ? ` (archivo ${i + 1} de ${ev.archivos.length})` : ''}`}>
                  <Eye aria-hidden className="h-3.5 w-3.5" />{ev.archivos.length > 1 ? `Evidencia ${i + 1}` : 'Ver evidencia'}</button>)}
                {canWrite && !g.externa && g.retorno_estado !== 'RETORNADA' && <button type="button" onClick={() => onRetorno(g)} className={boton}><Undo2 aria-hidden className="h-3.5 w-3.5" />Marcar retornada</button>}
                {canWrite && !g.externa && <button type="button" onClick={() => onIncidencia(g)} className={boton}><Plus aria-hidden className="h-3.5 w-3.5" />Incidencia</button>}
                {g.retorno_archivo && <button type="button" onClick={() => void verCargo(g.retorno_archivo!)} className={boton}><FileText aria-hidden className="h-3.5 w-3.5" />Ver cargo</button>}
                {!g.externa && <button type="button" onClick={() => onEditar(g)} className={boton} aria-label={`${canWrite ? 'Editar' : 'Ver'} la guía ${g.guia}`}><Pencil aria-hidden className="h-3.5 w-3.5" />{canWrite ? 'Editar' : 'Ver'}</button>}
                {canWrite && <button type="button" onClick={() => setQuitar(g.guia_key)} className={boton} aria-label={`Quitar la guía ${g.guia} del servicio`}><Unlink aria-hidden className="h-3.5 w-3.5" />Quitar</button>}
              </>}
            </span>
            {canWrite && !ev.subir.permitido && ev.subir.motivo && ev.estado !== 'VALIDADA' && ev.estado !== 'NO_APLICA' &&
              <p className="basis-full text-[11px] text-[#6B655F]"><Info aria-hidden className="mr-1 inline h-3 w-3" />Subir guía firmada: {ev.subir.motivo}.</p>}
          </li>
        })}</ul>}

      {canWrite && <div className="space-y-2 pt-1">
        <h3 className="text-sm font-bold text-[#1F1D1B]">Asignar guía</h3>
        {sinProgramar && <p className="flex items-center gap-1.5 rounded-md bg-[#E3ECF5] px-3 py-1.5 text-[#1F4A73]"><Info aria-hidden className="h-3.5 w-3.5" />{recojo ? 'Servicio sin programar: la guía del proveedor se registra cuando tenga ruta.' : 'Servicio sin programar: la guía se guarda y se vinculará a la ruta cuando se programe.'}</p>}
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void asignar(separarGuias(texto), 'texto') }}>
          <label className="min-w-56 flex-1 text-[13px] text-[#5E5954]">Número(s) de guía <span className="text-[#8A847E]">(separe varias con coma o espacio)</span>
            <input value={texto} onChange={e => setTexto(e.target.value)} placeholder={admite.ejemplo} className="mt-1 block h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]" /></label>
          <button type="submit" disabled={!!asignando || !texto.trim()} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-jrm-navy px-3 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
            {asignando === 'texto' ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Link2 aria-hidden className="h-4 w-4" />}Asignar</button>
        </form>
        {admite.ayuda && <p className="text-[#6B655F]">{admite.ayuda}</p>}
        {!recojo && s.sugeridas.length > 0 && <div>
          <p className="mb-1 text-[#5E5954]">Sugeridas del ERP (misma OT, sin servicio):</p>
          <ul className="flex flex-wrap gap-1.5" aria-label="Guías sugeridas">{s.sugeridas.map(g => <li key={g.guia_key}>
            <button type="button" disabled={!!asignando} onClick={() => void asignar([g.guia], g.guia_key)} aria-label={`Asignar la guía sugerida ${g.guia}`}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-dashed border-[#2F6FA8] bg-white px-3 font-semibold text-[#1F4A73] hover:bg-[#E3ECF5] disabled:opacity-50">
              {asignando === g.guia_key ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Plus aria-hidden className="h-3.5 w-3.5" />}
              {g.guia}{g.fecha && <span className="font-normal"> · {fechaPe(g.fecha).slice(0, 5)}</span>}{g.peso_kg != null && <span className="font-normal"> · {fmtTn(tn(g.peso_kg), 1)} t</span>}</button>
          </li>)}</ul>
        </div>}
        {errores.length > 0 && <ul role="alert" className="space-y-0.5 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{errores.map(e => <li key={e}>{e}</li>)}</ul>}
      </div>}
    </section>

    <section aria-label="Documentación del servicio" className="min-w-0 space-y-2">
      <h3 className="text-sm font-bold text-[#1F1D1B]">Documentación</h3>
      <p className="flex flex-wrap items-center gap-2"><StatusBadge tone={DOC_ESTADO_TONO[s.doc_estado]}>{DOC_ESTADO_LABEL[s.doc_estado]}</StatusBadge>
        <span className="text-[#5E5954]">Retorno {s.retorno.retornadas + s.retorno.pendientes ? `${s.retorno.retornadas}/${s.retorno.retornadas + s.retorno.pendientes}` : s.retorno.total ? 'no aplica' : '—'}{s.retorno.vencidas ? ` · ${s.retorno.vencidas} vencida(s)` : ''}</span></p>
      {s.faltantes_items.length > 0
        ? <div><p className="mb-1 text-[#5E5954]">Falta{s.dispatch_status === 'PROGRAMADO' ? ' antes de la salida' : ' para el cierre documentario'} (igual que en Documentos de Despacho):</p>
          <ul className="flex flex-wrap gap-1" aria-label="Documentos faltantes">{s.faltantes_items.map(m => <li key={m.codigo}
            title={m.donde === 'GUIAS' ? 'Se resuelve aquí: asigne el número o suba la guía firmada' : 'Se resuelve en Documentos de Despacho'}
            className="rounded-full bg-[#FBEBD9] px-2 py-0.5 font-semibold text-[#7A3F0D]">{m.texto}{m.donde === 'DOCUMENTOS' && <span className="font-normal"> · Documentos</span>}</li>)}</ul>
          {faltaEnDocumentos && s.dispatch_id && <Link href={documentosHref(s.dispatch_id, s.dispatch_status, s.fecha)}
            className="mt-1.5 inline-flex items-center gap-1 font-semibold text-[#1F5C99] hover:underline">Resolver en Documentos<ExternalLink aria-hidden className="h-3.5 w-3.5" /></Link>}</div>
        : s.doc_estado !== 'SIN_PROGRAMAR' && <p className="text-[#2D5229]">Sin documentos pendientes.</p>}
      {s.direccion && <p className="text-[#5E5954]">Destino: {s.direccion}</p>}
      {s.dispatch_id
        ? <Link href={documentosHref(s.dispatch_id, s.dispatch_status, s.fecha)} className="inline-flex items-center gap-1 font-semibold text-[#1F5C99] hover:underline">Abrir en Documentos de Despacho<ExternalLink aria-hidden className="h-3.5 w-3.5" /></Link>
        : <p className="text-[#6B655F]">Sin despacho programado: el Packing List y demás documentos se cargan cuando el servicio tenga ruta.</p>}
      {canWrite && s.dispatch_id && s.dispatch_status !== 'PROGRAMADO' && <p><button type="button" disabled={enviando} onClick={() => void enviarCorreo()} className={boton}>
        {enviando ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Mail aria-hidden className="h-3.5 w-3.5" />}Enviar guía y Packing List por correo</button></p>}
    </section>
  </div>
}
