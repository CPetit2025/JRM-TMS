'use client'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, CircleSlash, Clock, FileCheck2, Loader2, Percent, RefreshCw, Scale, Search, ShieldAlert, ShieldCheck, Truck, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Cut } from '@/components/ui/cut'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { KpiStatCard } from '@/components/ui/kpi-stat-card'
import { StatusBadge } from '@/components/ui/status-badge'
import { ServiceTypeBadge } from '@/components/ui/service-type-badge'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { SERVICE_KINDS, type ServiceKind } from '@/lib/request-service'
import {
  MODALIDAD_LABEL, RETORNO_DIAS_LIMITE, type GuiaDoc, type GuiaModalidad, type ServicioDoc, type ServicioDocEstado, type ServicioGuia,
  type ServiciosFiltros, type ServiciosListado,
} from '@/lib/documentario/guias-types'
import { DOC_ESTADO_LABEL, DOC_ESTADO_TONO, EXTERNA_LABEL, cargarGuia, fechaPe, fmtEntero, fmtTn, inicioMes, limaHoy, puntoRetorno, retornoChip } from '@/lib/documentario/guias-ui'
import { GuiasServicioDetalle } from './GuiasServicioDetalle'
import { GuiasRetornoModal, type GuiaRetornable } from './GuiasRetornoModal'
import { GuiasIncidenciaModal } from './GuiasIncidenciaModal'
import { GuiasEditor } from './GuiasEditor'

const OPCIONES_VACIAS: ServiciosListado['opciones'] = { clientes: [], transportistas: [], regiones: [] }
const filtrosIniciales = (): ServiciosFiltros => ({ desde: inicioMes(), hasta: limaHoy() })
const RETORNO_FILTRO: Record<NonNullable<ServiciosFiltros['retorno']>, string> = { CON_PENDIENTES: 'Con pendientes', VENCIDAS: `Con vencidas (> ${RETORNO_DIAS_LIMITE} d)`, COMPLETO: 'Completo' }
const tipoTexto = (t: string | null) => t ? t.replaceAll('_', ' ').toLowerCase().replace(/^./, c => c.toUpperCase()) : '—'

// Columnas (ordenan todas las filas): título y valor
const COLS: { h: string; v: (s: ServicioDoc) => string | number | null; num?: boolean }[] = [
  { h: 'Fecha', v: s => s.fecha }, { h: 'N° servicio', v: s => s.request_number }, { h: 'OT', v: s => Number(s.ot) || s.ot }, { h: 'Cliente', v: s => s.cliente },
  { h: 'Tipo de servicio', v: s => s.tipo_servicio }, { h: 'Transportista', v: s => s.transportista }, { h: 'Placa', v: s => s.placa },
  { h: 'Conductor', v: s => s.conductor }, { h: 'Peso TN', v: s => s.peso_tn, num: true }, { h: 'Distrito', v: s => s.distrito }, { h: 'Región', v: s => s.region },
  { h: 'Guías', v: s => s.guias.length }, { h: 'Estado documentario', v: s => DOC_ESTADO_LABEL[s.doc_estado] }, { h: 'Faltan', v: s => s.faltantes.length, num: true }, { h: 'Retorno', v: s => s.retorno.retornadas + s.retorno.pendientes ? s.retorno.retornadas / (s.retorno.retornadas + s.retorno.pendientes) : -1 },
]

/** Pestaña «Servicios» (principal): una fila por servicio registrado; al pulsarla se despliega debajo el panel para
 *  asignar guías, gestionar su retorno e incidencias y ver la documentación faltante, sin salir de la pantalla. */
export function GuiasServicios({ canWrite, onVerIncidencias, servicio, onQuitarServicio }: {
  canWrite: boolean; onVerIncidencias: () => void
  /** Enlace directo ?servicio=<request_id> (p. ej. desde Documentos de Despacho): solo ese servicio, con su panel abierto. */
  servicio?: string | null; onQuitarServicio?: () => void
}) {
  const supabase = useMemo(() => createClient(), [])
  const [f, setF] = useState<ServiciosFiltros>(() => servicio ? { request_id: servicio } : filtrosIniciales())
  const [textoLibre, setTextoLibre] = useState('')
  const [datos, setDatos] = useState<ServiciosListado | null>(null)
  const [opciones, setOpciones] = useState(OPCIONES_VACIAS)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [abierto, setAbierto] = useState<string | null>(servicio ?? null)
  const [retorno, setRetorno] = useState<GuiaRetornable[] | null>(null)
  const [incidencia, setIncidencia] = useState<ServicioGuia | null>(null)
  const [editar, setEditar] = useState<GuiaDoc | null>(null)
  const [abriendo, setAbriendo] = useState<string | null>(null)
  // Cualquier otro filtro deja el enlace directo a un servicio y vuelve al listado del período
  const set = <K extends keyof ServiciosFiltros>(k: K, v: ServiciosFiltros[K]) => {
    if (f.request_id) onQuitarServicio?.()
    setF(p => ({ ...(p.request_id ? filtrosIniciales() : p), [k]: v || undefined }))
  }

  useEffect(() => { const t = setTimeout(() => setF(p => ({ ...p, texto: textoLibre.trim() || undefined })), 350); return () => clearTimeout(t) }, [textoLibre])

  // Se vuelve a listar sin vaciar la tabla: la fila abierta y la posición de la página se conservan
  const consulta = useRef(0)
  const cargar = useCallback(async () => {
    const n = ++consulta.current
    setCargando(true)
    const { data, error: e } = await supabase.rpc('guias_doc_servicios', { p_filtros: f })
    if (n !== consulta.current) return
    if (e) setError(`No se pudo cargar los servicios: ${errorMessage(e)}`)
    else { const r = data as ServiciosListado; setError(''); setDatos(r); if (r?.opciones) setOpciones(r.opciones) }
    setCargando(false)
  }, [supabase, f])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargar() }, [cargar])

  const filas = useMemo(() => datos?.filas ?? [], [datos])
  const s = datos?.resumen
  const pg = usePagination(filas, 'guias-servicios', (r, col) => COLS[col - 1]?.v(r) ?? null)
  const activos = Object.entries(f).some(([k, v]) => v && !['desde', 'hasta'].includes(k)) || f.desde !== inicioMes() || f.hasta !== limaHoy()
  const limpiar = () => { setF(filtrosIniciales()); setTextoLibre(''); if (f.request_id) onQuitarServicio?.() }
  const quitarServicio = () => { setF(filtrosIniciales()); setAbierto(null); onQuitarServicio?.() }
  const alternar = (id: string) => setAbierto(a => a === id ? null : id)

  const retornable = (svc: ServicioDoc, g: ServicioGuia): GuiaRetornable => ({ guia_key: g.guia_key, guia: g.guia, fecha: g.fecha, cliente: svc.cliente, dispatch_id: svc.dispatch_id })
  const abrirEditor = async (g: ServicioGuia) => {
    setAbriendo(g.guia_key)
    try { setEditar(await cargarGuia(supabase, g)) } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo abrir la guía') } finally { setAbriendo(null) }
  }
  const nCols = COLS.length + 1

  return <div className="space-y-3">
    <section aria-label="Indicadores del período" className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
      <KpiStatCard label="Servicios" value={fmtEntero(s?.servicios)} icon={<Truck className="h-5 w-5" />} loading={cargando && !s} />
      <KpiStatCard label="Sin guía" value={fmtEntero(s?.sin_guia)} icon={<CircleSlash className="h-5 w-5" />} tone="violet" loading={cargando && !s}
        active={!!f.sin_guia} onClick={() => set('sin_guia', !f.sin_guia)} />
      <KpiStatCard label="Guías" value={fmtEntero(s?.guias)} icon={<FileCheck2 className="h-5 w-5" />} tone="slate" loading={cargando && !s} />
      <KpiStatCard label="Peso (TN)" value={fmtTn(s?.peso_tn, 1)} icon={<Scale className="h-5 w-5" />} tone="slate" loading={cargando && !s} />
      <KpiStatCard label="% retorno" value={s?.pct_retorno == null ? '—' : `${Math.round(s.pct_retorno)} %`} icon={<Percent className="h-5 w-5" />} tone="emerald" loading={cargando && !s} />
      <KpiStatCard label="Guías pendientes" value={fmtEntero(s?.pendientes)} icon={<Clock className="h-5 w-5" />} tone="amber" loading={cargando && !s}
        active={f.retorno === 'CON_PENDIENTES'} onClick={() => set('retorno', f.retorno === 'CON_PENDIENTES' ? undefined : 'CON_PENDIENTES')} />
      <KpiStatCard label={`Vencidas (> ${RETORNO_DIAS_LIMITE} d)`} value={fmtEntero(s?.vencidas)} icon={<TriangleAlert className="h-5 w-5" />} tone="rose" loading={cargando && !s}
        active={f.retorno === 'VENCIDAS'} onClick={() => set('retorno', f.retorno === 'VENCIDAS' ? undefined : 'VENCIDAS')} />
      <KpiStatCard label="Doc. completa" value={fmtEntero(s?.doc_completos)} icon={<ShieldCheck className="h-5 w-5" />} tone="emerald" loading={cargando && !s}
        active={f.doc_estado === 'COMPLETO'} onClick={() => set('doc_estado', f.doc_estado === 'COMPLETO' ? undefined : 'COMPLETO')} />
    </section>
    {!!s?.incidencias_abiertas && <button type="button" onClick={onVerIncidencias} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#A85A1E] hover:underline"><ShieldAlert aria-hidden className="h-4 w-4" />{s.incidencias_abiertas} incidencia(s) abiertas · ver</button>}

    <FilterToolbar label="Filtros de servicios" onClear={activos ? limpiar : undefined}>
      <FilterField label="Buscar" className="min-w-52 flex-1 basis-56">
        <span className="relative block"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-[#8A847E]" />
          <input value={textoLibre} onChange={e => { if (f.request_id) quitarServicio(); setTextoLibre(e.target.value) }} placeholder="Servicio, OT, cliente, guía o placa" className={`${filterControl} pl-9`} /></span>
      </FilterField>
      <FilterField label="Desde" className="w-40"><input type="date" value={f.desde ?? ''} max={f.hasta} onChange={e => set('desde', e.target.value)} className={filterControl} /></FilterField>
      <FilterField label="Hasta" className="w-40"><input type="date" value={f.hasta ?? ''} min={f.desde} onChange={e => set('hasta', e.target.value)} className={filterControl} /></FilterField>
      <FilterField label="Cliente" className="w-56"><select value={f.cliente ?? ''} onChange={e => set('cliente', e.target.value)} className={filterControl}>
        <option value="">Todos</option>{opciones.clientes.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <FilterField label="Transportista" className="w-52"><select value={f.transportista ?? ''} onChange={e => set('transportista', e.target.value)} className={filterControl}>
        <option value="">Todos</option>{opciones.transportistas.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <FilterField label="Modalidad" className="w-48"><select value={f.modalidad ?? ''} onChange={e => set('modalidad', e.target.value as GuiaModalidad)} className={filterControl}>
        <option value="">Todas</option>{(Object.keys(MODALIDAD_LABEL) as GuiaModalidad[]).map(m => <option key={m} value={m}>{MODALIDAD_LABEL[m]}</option>)}</select></FilterField>
      <FilterField label="Región" className="w-40"><select value={f.region ?? ''} onChange={e => set('region', e.target.value)} className={filterControl}>
        <option value="">Todas</option>{opciones.regiones.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <FilterField label="Estado documentario" className="w-44"><select value={f.doc_estado ?? ''} onChange={e => set('doc_estado', e.target.value as ServicioDocEstado)} className={filterControl}>
        <option value="">Todos</option>{(Object.keys(DOC_ESTADO_LABEL) as ServicioDocEstado[]).map(k => <option key={k} value={k}>{DOC_ESTADO_LABEL[k]}</option>)}</select></FilterField>
      <FilterField label="Retorno" className="w-48"><select value={f.retorno ?? ''} onChange={e => set('retorno', e.target.value as ServiciosFiltros['retorno'])} className={filterControl}>
        <option value="">Todos</option>{(Object.keys(RETORNO_FILTRO) as NonNullable<ServiciosFiltros['retorno']>[]).map(k => <option key={k} value={k}>{RETORNO_FILTRO[k]}</option>)}</select></FilterField>
      <label className="inline-flex h-10 items-center gap-2 text-sm text-[#45413D]"><input type="checkbox" checked={!!f.sin_guia} onChange={e => set('sin_guia', e.target.checked)} className="h-4 w-4" />Sin guía</label>
      <button type="button" onClick={() => void cargar()} disabled={cargando} className="inline-flex h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50">
        <RefreshCw aria-hidden className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />Recargar</button>
    </FilterToolbar>

    {f.request_id && <p role="status" className="flex flex-wrap items-center gap-2 rounded-jrm border border-[#B9CDE2] bg-[#E3ECF5] px-3 py-2 text-sm text-[#1F4A73]">
      Mostrando solo el servicio {filas[0]?.request_number ?? 'pedido'}{filas[0]?.cliente ? ` · ${filas[0].cliente}` : ''} (sin filtro de fechas).
      <button type="button" onClick={quitarServicio} className="font-semibold underline hover:no-underline">Ver todos los servicios</button></p>}
    {error && <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {datos?.truncado && <p role="status" className="rounded-jrm border border-[#E9C9A5] bg-[#FBEBD9] px-3 py-2 text-sm text-[#7A3F0D]">Se muestran los primeros {fmtEntero(filas.length)} servicios: acote el período o los filtros para ver el resto.</p>}

    <section aria-label="Servicios" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      {cargando && !datos ? <p role="status" className="flex justify-center p-10"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando servicios…</span></p>
        : !filas.length ? <p className="p-8 text-center text-sm text-[#6B655F]">{activos ? 'Ningún servicio con estos filtros.' : 'Sin servicios en el período.'}</p>
        : <>
          <div className="overflow-x-auto [container-type:inline-size]"><DataTable dense onSortChange={pg.onSortChange} className="min-w-[1500px] whitespace-nowrap text-xs">
            <caption className="sr-only">Servicios registrados con sus guías, estado documentario y retorno. Pulse una fila para desplegar sus guías y acciones.</caption>
            <thead><tr><th scope="col" className="w-9"><span className="sr-only">Desplegar</span></th>{COLS.map(c => <th key={c.h} scope="col" className={c.num ? 'text-right' : ''}>{c.h}</th>)}</tr></thead>
            <tbody>{pg.pageRows.map(r => {
              const abierta = abierto === r.request_id, panel = `servicio-panel-${r.request_id}`
              const kind = r.tipo_servicio && r.tipo_servicio in SERVICE_KINDS ? r.tipo_servicio as ServiceKind : null
              return <Fragment key={r.request_id}>
                <tr onClick={() => alternar(r.request_id)} className={`cursor-pointer border-t border-[#EFECE8] align-top hover:bg-[#FAF9F7] ${abierta ? 'bg-[#F3F1EE]' : ''}`}>
                  <td className="p-2"><button type="button" aria-expanded={abierta} aria-controls={panel} onClick={e => { e.stopPropagation(); alternar(r.request_id) }}
                    aria-label={`${abierta ? 'Ocultar' : 'Ver'} guías del servicio ${r.request_number ?? ''}`} className="grid h-7 w-7 place-items-center rounded-md hover:bg-[#EFECE8] focus-visible:outline-2 focus-visible:outline-jrm-navy">
                    <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${abierta ? 'rotate-180' : ''}`} /></button></td>
                  <td className="whitespace-nowrap p-2">{fechaPe(r.fecha)}</td>
                  <td className="whitespace-nowrap p-2 font-semibold text-[#1F1D1B]">{r.request_number ?? '—'}</td>
                  <td className="p-2 tabular-nums">{r.ot || '—'}</td>
                  <td className="p-2"><Cut>{r.cliente || '—'}</Cut></td>
                  <td className="p-2">{kind ? <ServiceTypeBadge kind={kind} /> : tipoTexto(r.tipo_servicio)}</td>
                  <td className="p-2"><Cut max="max-w-48">{r.transportista || '—'}</Cut></td>
                  <td className="whitespace-nowrap p-2">{r.placa || '—'}</td>
                  <td className="p-2"><Cut max="max-w-48">{r.conductor || '—'}</Cut></td>
                  <td className="p-2 text-right tabular-nums">{fmtTn(r.peso_tn)}</td>
                  <td className="p-2"><Cut max="max-w-40">{r.distrito || '—'}</Cut></td>
                  <td className="p-2"><Cut max="max-w-32">{r.region || '—'}</Cut></td>
                  <td className="p-2">{r.guias.length
                    ? <ul className="flex items-center gap-1" aria-label="Guías">{r.guias.slice(0, 1).map(g => <li key={g.guia_key} title={g.externa ? EXTERNA_LABEL[g.externa] : retornoChip(g).label}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#EFECE8] px-2 py-0.5 font-semibold text-[#1F1D1B]"><span aria-hidden className={`h-2 w-2 rounded-full ${puntoRetorno(g)}`} />{g.guia}<span className="sr-only"> ({retornoChip(g).label})</span></li>)}
                        {r.guias.length > 1 && <li className="rounded-full bg-[#EFECE8] px-2 py-0.5 font-semibold text-[#1F1D1B]" title={r.guias.slice(1).map(g => `${g.guia} (${retornoChip(g).label})`).join('\n')}>+{r.guias.length - 1}<span className="sr-only"> más: {r.guias.slice(1).map(g => g.guia).join(', ')}</span></li>}</ul>
                    : <span className="text-[#8C1D18]">Sin guía{r.sugeridas.length ? <span className="text-[#1F4A73]"> · {r.sugeridas.length} sugerida(s)</span> : null}</span>}</td>
                  <td className="whitespace-nowrap p-2"><StatusBadge tone={DOC_ESTADO_TONO[r.doc_estado]}>{DOC_ESTADO_LABEL[r.doc_estado]}</StatusBadge></td>
                  <td className={`p-2 text-right tabular-nums ${r.faltantes.length ? 'font-semibold text-[#7A3F0D]' : 'text-[#6B655F]'}`}>{r.faltantes.length || '—'}</td>
                  <td className="whitespace-nowrap p-2 tabular-nums">{r.retorno.retornadas + r.retorno.pendientes ? <span className={r.retorno.vencidas ? 'font-semibold text-[#8C1D18]' : r.retorno.pendientes ? 'text-[#7A3F0D]' : 'text-[#2D5229]'}>{r.retorno.retornadas}/{r.retorno.retornadas + r.retorno.pendientes}</span> : r.retorno.total ? <span className="text-[#6B655F]">No aplica</span> : '—'}
                    {r.retorno.vencidas > 0 && <span className="text-[#8C1D18]"> · {r.retorno.vencidas} vencida(s)</span>}</td>
                </tr>
                {abierta && <tr className="border-t border-jrm-line"><td colSpan={nCols} id={panel} className="whitespace-normal p-0"><div className="sticky left-0 w-[100cqw]">
                  <GuiasServicioDetalle servicio={r} canWrite={canWrite} onChanged={() => void cargar()}
                    onRetorno={g => setRetorno([retornable(r, g)])} onIncidencia={setIncidencia} onEditar={g => void abrirEditor(g)} />
                  {abriendo && <p role="status" className="px-3 pb-2 text-xs text-[#6B655F]"><Loader2 aria-hidden className="mr-1 inline h-3.5 w-3.5 animate-spin" />Abriendo guía…</p>}
                </div></td></tr>}
              </Fragment>
            })}</tbody>
          </DataTable></div>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="servicios" compact />
        </>}
    </section>

    {retorno && <GuiasRetornoModal guias={retorno} onClose={() => setRetorno(null)} onDone={() => { setRetorno(null); setEditar(null); void cargar() }} />}
    {incidencia && <GuiasIncidenciaModal guia={incidencia} onClose={() => setIncidencia(null)} onDone={() => { setIncidencia(null); void cargar() }} />}
    {editar && <GuiasEditor guia={editar} opciones={opciones} canWrite={canWrite} existe={() => false} onClose={() => setEditar(null)}
      onSaved={() => { setEditar(null); void cargar() }} onChanged={() => void cargar()} onRetorno={g => setRetorno([g])} />}
  </div>
}
