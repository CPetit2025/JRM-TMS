'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, ExternalLink, FileText, Loader2, Lock, Plus, Save, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import Link from 'next/link'
import { Modal } from '@/components/ui/modal'
import { StatusBadge } from '@/components/ui/status-badge'
import { createClient } from '@/lib/supabase/client'
import {
  MODALIDAD_LABEL, type GuiaDoc, type GuiaDocEditable, type GuiaIncidencia, type GuiaModalidad,
} from '@/lib/documentario/guias-types'
import {
  CAMPO_LABEL, ORIGEN_LABEL, RETORNO_FUENTE_LABEL, diasTexto, fechaHoraPe, fechaPe, guiaKey, incidenciaLabel, limaHoy, listarIncidencias, retornoChip, rpcEscritura,
  tipoDeGuia, urlCargo,
} from '@/lib/documentario/guias-ui'
import { GuiasIncidenciaModal } from './GuiasIncidenciaModal'

type Campo = keyof GuiaDocEditable
/** Sugerencias de los campos de texto (del listado de guías o de servicios). */
export type OpcionesEditor = { clientes: string[]; transportistas: string[]; regiones: string[] }
type Form = Record<Campo, string>
const NUMERICOS: Campo[] = ['peso_kg']
// Vendedor, parihuelas, tacos y auditor siguen en la base pero ya no se muestran ni se editan (17-dic-2026)
const OCULTOS: Campo[] = ['vendedor', 'parihuelas', 'tacos', 'auditor']
const CAMPOS = (Object.keys(CAMPO_LABEL) as Campo[]).filter(c => !OCULTOS.includes(c))
const control = 'h-10 w-full min-w-0 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8] disabled:bg-[#F5F4F2] disabled:text-[#6B655F]'

const aForm = (g: GuiaDoc | null): Form => Object.fromEntries(CAMPOS.map(c => {
  // Alta: el tipo no se fija de entrada; se deduce del número (ND99-… → ND) y solo se envía si el usuario lo cambia
  const v = g ? g[c] : c === 'fecha' ? limaHoy() : null
  return [c, v == null ? '' : String(v)]
})) as Form

/** Panel lateral de una guía: edición de los campos descriptivos (los tocados a mano quedan marcados y la
 *  sincronización no los pisa), retorno e historial de incidencias. Sin `guia` es el alta MANUAL. */
export function GuiasEditor({ guia, opciones, canWrite, existe, onClose, onSaved, onChanged, onRetorno }: {
  guia: GuiaDoc | null; opciones: OpcionesEditor; canWrite: boolean; existe: (key: string) => boolean
  onClose: () => void; onSaved: () => void; onChanged: () => void; onRetorno?: (g: GuiaDoc) => void
}) {
  const nueva = !guia
  const original = useMemo(() => aForm(guia), [guia])
  const [form, setForm] = useState<Form>(original)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [incidencias, setIncidencias] = useState<GuiaIncidencia[] | null>(null)
  const [errorInc, setErrorInc] = useState('')
  const [registrar, setRegistrar] = useState(false)
  const [cerrando, setCerrando] = useState<string | null>(null)
  const editados = new Set(guia?.editados ?? [])
  const cambios = CAMPOS.filter(c => form[c].trim() !== original[c].trim())
  const set = (c: Campo, v: string) => setForm(f => ({ ...f, [c]: v }))

  const cargarIncidencias = useCallback(async () => {
    if (!guia) return
    try { setIncidencias(await listarIncidencias(createClient(), { guia_key: guia.guia_key })); setErrorInc('') }
    catch (e) { setErrorInc(e instanceof Error ? e.message : 'No se pudo consultar las incidencias'); setIncidencias([]) }
  }, [guia])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargarIncidencias() }, [cargarIncidencias])

  const guardar = async () => {
    const guiaTxt = form.guia.trim()
    if (!guiaTxt) { setError('Indique el número de guía.'); return }
    const key = nueva ? guiaKey(guiaTxt) : guia.guia_key
    if (nueva && existe(key)) { setError(`La guía ${key} ya está registrada: búsquela en la tabla para editarla.`); return }
    const enviar = nueva ? CAMPOS.filter(c => form[c].trim() !== '') : cambios
    if (!enviar.length) { onClose(); return }
    const campos: Record<string, string | number | null> = {}
    for (const c of enviar) {
      const v = form[c].trim()
      if (NUMERICOS.includes(c) && v !== '') {
        const n = Number(v.replace(',', '.'))
        if (!Number.isFinite(n) || n < 0) { setError(`${CAMPO_LABEL[c]}: ingrese un número válido.`); return }
        campos[c] = c === 'peso_kg' ? n : Math.round(n)
      } else campos[c] = v === '' ? null : c === 'placa' ? v.toUpperCase().replace(/\s+/g, '') : v
    }
    if (nueva) campos.guia = guiaTxt
    setGuardando(true); setError('')
    try {
      await rpcEscritura(createClient(), 'guias_doc_guardar', { p_guia_key: key, p_campos: campos })
      toast.success(nueva ? `Guía ${key} registrada` : 'Cambios guardados')
      onSaved()
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar') } finally { setGuardando(false) }
  }

  const cerrar = async (id: string) => {
    setCerrando(id)
    try { await rpcEscritura(createClient(), 'guias_doc_incidencia', { p_accion: 'cerrar', p_datos: { id } }); toast.success('Incidencia cerrada'); await cargarIncidencias(); onChanged() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo cerrar la incidencia') } finally { setCerrando(null) }
  }

  const abrirCargo = async (path: string) => {
    const url = await urlCargo(createClient(), path)
    if (url) window.open(url, '_blank', 'noopener'); else toast.error('No se pudo abrir el cargo')
  }

  const lectura = !canWrite
  const campo = (c: Campo, opts: { type?: string; list?: string; className?: string; inputMode?: 'decimal' | 'numeric'; textarea?: boolean } = {}) => {
    const marcado = editados.has(c), cambiado = form[c].trim() !== original[c].trim()
    const id = `guia-${c}`
    return <div className={`min-w-0 ${opts.className ?? ''}`}>
      <label htmlFor={id} className="flex items-center gap-1.5 text-[13px] text-[#5E5954]">{CAMPO_LABEL[c]}
        {marcado && <span title="Editado a mano: la sincronización con ERP/TMS no lo cambia" className="rounded bg-[#FBEBD9] px-1.5 text-[10px] font-semibold text-[#7A3F0D]">editado</span>}
        {cambiado && <span className="sr-only">(modificado, sin guardar)</span>}
        {cambiado && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[#2F6FA8]" />}</label>
      {opts.textarea
        ? <textarea id={id} value={form[c]} disabled={lectura} onChange={e => set(c, e.target.value)} rows={2} className={`mt-1 block w-full rounded-md border border-[#C9C4BE] bg-white px-3 py-2 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8] disabled:bg-[#F5F4F2] ${marcado ? 'border-l-4 border-l-[#D9A066]' : ''}`} />
        : <input id={id} type={opts.type ?? 'text'} list={opts.list} inputMode={opts.inputMode} value={form[c]} disabled={lectura} onChange={e => set(c, e.target.value)}
            className={`mt-1 block ${control} ${marcado ? 'border-l-4 border-l-[#D9A066]' : ''}`} />}
    </div>
  }

  const chip = guia ? retornoChip(guia) : null
  const titulo = nueva ? 'Nueva guía (alta manual)' : `Guía ${guia.guia}`
  return <Modal side isOpen onClose={onClose} title={titulo} maxWidth="max-w-2xl"
    footer={canWrite ? <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs text-[#6B655F]" aria-live="polite">{nueva ? 'Origen: Manual.' : cambios.length ? `${cambios.length} campo(s) modificados` : 'Sin cambios'}</span>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="h-10 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Cerrar</button>
        <button type="button" onClick={() => void guardar()} disabled={guardando || (!nueva && !cambios.length)} className="inline-flex h-10 items-center gap-2 rounded-md bg-jrm-navy px-4 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
          {guardando ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Save aria-hidden className="h-4 w-4" />}{nueva ? 'Registrar guía' : 'Guardar cambios'}</button>
      </div>
    </div> : undefined}>
    <div className="space-y-5 text-sm">
      {guia && <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-[#EFECE8] px-2 py-0.5 text-xs font-semibold text-[#45413D]">{guia.tipo === 'ND' ? 'Nota de Despacho' : 'Guía de remisión'}</span>
        <span className="rounded bg-[#EFECE8] px-2 py-0.5 text-xs text-[#45413D]">Origen: {ORIGEN_LABEL[guia.origen]}</span>
        {guia.confirmada_at ? <StatusBadge tone="success"><CheckCircle2 aria-hidden className="mr-1 h-3.5 w-3.5" />Confirmada {fechaHoraPe(guia.confirmada_at)}</StatusBadge>
          : <StatusBadge tone="warning">Sin confirmar</StatusBadge>}
        {guia.dispatch_id && <Link href={`/torre-control?despacho=${guia.dispatch_id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-[#1F5C99] hover:underline">Ver despacho<ExternalLink aria-hidden className="h-3.5 w-3.5" /></Link>}
      </div>}
      {lectura && <p className="flex items-center gap-2 rounded-md bg-[#F5F4F2] px-3 py-2 text-xs text-[#5E5954]"><Lock aria-hidden className="h-3.5 w-3.5" />Solo lectura: su rol no tiene escritura en el módulo documentario.</p>}
      {!nueva && editados.size > 0 && <p className="text-xs text-[#6B655F]">Los campos marcados <span className="rounded bg-[#FBEBD9] px-1 font-semibold text-[#7A3F0D]">editado</span> fueron corregidos a mano y la sincronización ERP/TMS ya no los cambia.</p>}

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-xs font-bold uppercase tracking-wide text-[#6B655F]">Documento</legend>
        {nueva ? campo('guia', { className: 'sm:col-span-1' }) : <div><p className="text-[13px] text-[#5E5954]">Guía</p><p className="mt-1 flex h-10 items-center font-semibold text-[#1F1D1B]">{guia.guia}</p></div>}
        {nueva && <div className="min-w-0"><label htmlFor="guia-tipo" className="text-[13px] text-[#5E5954]">Tipo</label>
          <select id="guia-tipo" value={form.tipo || tipoDeGuia(form.guia)} onChange={e => set('tipo', e.target.value)} className={`mt-1 block ${control}`}>
            <option value="GR">Guía de remisión (GR)</option><option value="ND">Nota de Despacho (ND)</option></select>
          {!form.tipo && <span className="mt-0.5 block text-xs text-[#6B655F]">Deducido del número</span>}</div>}
        {campo('fecha', { type: 'date' })}
        {campo('ot', { inputMode: 'numeric' })}
        {campo('cliente', { list: 'guias-ed-clientes', className: 'sm:col-span-3' })}
      </fieldset>

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-xs font-bold uppercase tracking-wide text-[#6B655F]">Transporte</legend>
        {campo('transportista', { list: 'guias-ed-transportistas', className: 'sm:col-span-2' })}
        <div className="min-w-0"><label htmlFor="guia-modalidad" className="flex items-center gap-1.5 text-[13px] text-[#5E5954]">Modalidad
          {editados.has('modalidad') && <span className="rounded bg-[#FBEBD9] px-1.5 text-[10px] font-semibold text-[#7A3F0D]">editado</span>}</label>
          <select id="guia-modalidad" value={form.modalidad} disabled={lectura} onChange={e => set('modalidad', e.target.value)} className={`mt-1 block ${control}`}>
            <option value="">Sin dato</option>{(Object.keys(MODALIDAD_LABEL) as GuiaModalidad[]).map(m => <option key={m} value={m}>{MODALIDAD_LABEL[m]}</option>)}</select></div>
        {campo('placa')}
        {campo('marca')}
        {campo('conductor')}
        {campo('conductor_doc')}
      </fieldset>

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-xs font-bold uppercase tracking-wide text-[#6B655F]">Carga y destino</legend>
        <div className="min-w-0">{campo('peso_kg', { inputMode: 'decimal' })}
          {form.peso_kg && Number.isFinite(Number(form.peso_kg)) && <p className="mt-0.5 text-xs text-[#6B655F]">{(Number(form.peso_kg) / 1000).toLocaleString('es-PE', { maximumFractionDigits: 3 })} TN</p>}</div>
        {campo('direccion', { className: 'sm:col-span-2' })}
        {campo('distrito')}
        {campo('provincia')}
        {campo('region', { list: 'guias-ed-regiones' })}
      </fieldset>

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-xs font-bold uppercase tracking-wide text-[#6B655F]">Control</legend>
        {campo('responsable')}
        {campo('estado_final', { className: 'sm:col-span-2' })}
        {campo('observacion', { className: 'sm:col-span-3', textarea: true })}
      </fieldset>

      <datalist id="guias-ed-clientes">{opciones.clientes.map(v => <option key={v} value={v} />)}</datalist>
      <datalist id="guias-ed-transportistas">{opciones.transportistas.map(v => <option key={v} value={v} />)}</datalist>
      <datalist id="guias-ed-regiones">{opciones.regiones.map(v => <option key={v} value={v} />)}</datalist>

      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}

      {guia && <section aria-labelledby="guia-retorno-h" className="rounded-jrm border border-jrm-line bg-[#FAF9F7] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="guia-retorno-h" className="text-sm font-bold text-[#1F1D1B]">Retorno del cargo</h3>
          {canWrite && onRetorno && <button type="button" onClick={() => onRetorno(guia)} className="h-9 rounded-md border border-[#C9C4BE] bg-white px-3 text-xs font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Cambiar retorno</button>}
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
          <div><dt className="text-[#6B655F]">Estado</dt><dd>{chip && <StatusBadge tone={chip.tone}>{chip.label}</StatusBadge>}</dd></div>
          <div><dt className="text-[#6B655F]">{guia.retorno_estado === 'PENDIENTE' ? 'Sin retorno' : 'Fecha'}</dt><dd className="font-semibold">{guia.retorno_estado === 'PENDIENTE' ? diasTexto(guia.dias_sin_retorno) || '—' : fechaPe(guia.retorno_fecha)}</dd></div>
          <div><dt className="text-[#6B655F]">Fuente</dt><dd>{guia.retorno_fuente ? RETORNO_FUENTE_LABEL[guia.retorno_fuente] ?? guia.retorno_fuente : '—'}</dd></div>
          <div><dt className="text-[#6B655F]">Cargo</dt><dd>{guia.retorno_archivo
            ? <button type="button" onClick={() => void abrirCargo(guia.retorno_archivo!)} className="inline-flex items-center gap-1 font-semibold text-[#1F5C99] hover:underline"><FileText aria-hidden className="h-3.5 w-3.5" />Ver archivo</button> : '—'}</dd></div>
        </dl>
        {guia.retorno_obs && <p className="mt-2 text-xs text-[#45413D]">Observación: {guia.retorno_obs}</p>}
      </section>}

      {guia && <section aria-labelledby="guia-inc-h" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="guia-inc-h" className="text-sm font-bold text-[#1F1D1B]">Incidencias de la guía</h3>
          {canWrite && <button type="button" onClick={() => setRegistrar(true)} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#C9C4BE] bg-white px-3 text-xs font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]"><Plus aria-hidden className="h-3.5 w-3.5" />Registrar incidencia</button>}
        </div>
        {errorInc && <p role="alert" className="text-xs text-rose-800">{errorInc}</p>}
        {incidencias === null ? <p role="status" className="text-xs text-[#6B655F]"><Loader2 aria-hidden className="mr-1 inline h-3.5 w-3.5 animate-spin" />Cargando…</p>
          : !incidencias.length ? <p className="text-xs text-[#6B655F]">Sin incidencias registradas.</p>
          : <ol className="space-y-2">{incidencias.map(i => <li key={i.id} className="rounded-md border border-jrm-line bg-white p-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-[#1F1D1B]"><TriangleAlert aria-hidden className="h-3.5 w-3.5 text-[#A85A1E]" />{incidenciaLabel(i.tipo)}</span>
              <span className="flex items-center gap-2">
                <StatusBadge tone={i.estado === 'ABIERTA' ? 'warning' : 'neutral'}>{i.estado === 'ABIERTA' ? 'Abierta' : 'Cerrada'}</StatusBadge>
                {canWrite && i.estado === 'ABIERTA' && <button type="button" disabled={cerrando === i.id} onClick={() => void cerrar(i.id)} className="h-8 rounded-md border border-[#C9C4BE] px-2 font-semibold hover:bg-[#F5F4F2] disabled:opacity-50">{cerrando === i.id ? 'Cerrando…' : 'Cerrar'}</button>}
              </span>
            </div>
            {i.detalle && <p className="mt-1 text-[#45413D]">{i.detalle}</p>}
            <p className="mt-1 text-[#6B655F]">{fechaPe(i.fecha_reporte)}{i.reportado_por ? ` · ${i.reportado_por}` : ''}{i.cerrada_at ? ` · cerrada ${fechaHoraPe(i.cerrada_at)}` : ''}</p>
          </li>)}</ol>}
      </section>}
      {guia && <p className="text-[11px] text-[#8A847E]">Última actualización: {fechaHoraPe(guia.updated_at)}</p>}
    </div>
    {registrar && guia && <GuiasIncidenciaModal guia={guia} onClose={() => setRegistrar(false)} onDone={() => { setRegistrar(false); void cargarIncidencias(); onChanged() }} />}
  </Modal>
}
