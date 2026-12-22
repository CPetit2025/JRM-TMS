'use client'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChevronDown, Loader2, RefreshCw, Search } from 'lucide-react'
import { toast } from 'sonner'
import { DataTable } from '@/components/ui/data-table'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { PageHeader } from '@/components/ui/page-header'
import { StatusBadge } from '@/components/ui/status-badge'
import { TablePagination } from '@/components/ui/table-pagination'
import { DeliveryReview, type DeliveryReviewTarget } from '@/components/delivery/DeliveryReview'
import { usePermissions } from '@/hooks/usePermissions'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { documentaryHref } from '@/lib/economic-closure'
import type { GuiaDoc, ServicioDoc, ServicioGuia, ServiciosListado } from '@/lib/documentario/guias-types'
import { cargarGuia, fechaPe } from '@/lib/documentario/guias-ui'
import {
  DIAS_RECIENTE, PASOS, PASOS_ORDEN, enAntiguedad, esRechazo, faltaPrincipal, puedeActuar, queFalta,
  type Antiguedad, type PasoPendiente, type PendienteDoc, type PendientesListado, type Responsable,
} from '@/lib/documentario/pendientes'
import { GuiasServicioDetalle } from './GuiasServicioDetalle'
import { GuiasRetornoModal, type GuiaRetornable } from './GuiasRetornoModal'
import { GuiasEvidenciaModal } from './GuiasEvidenciaModal'
import { GuiasIncidenciaModal } from './GuiasIncidenciaModal'
import { GuiasEditor } from './GuiasEditor'
import { CierresResueltos } from './CierresResueltos'
import { PackingPendienteModal, ResolverCierreModal } from './PendienteModales'

const clave = (f: Pick<PendienteDoc, 'dispatch_id' | 'request_id'>) => `${f.dispatch_id}/${f.request_id}`
const boton = 'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-xs font-semibold disabled:opacity-50'
const COLS: ((f: PendienteDoc) => string | number | null)[] = [
  f => f.fecha, f => f.viaje, f => f.solicitud, f => f.cliente, f => f.distrito, f => f.placa, f => f.conductor,
  f => `${f.paso}. ${faltaPrincipal(f)}`, f => f.faltantes.includes('PACKING_LIST') ? 'Falta' : null, f => f.guias[0] ?? null, f => PASOS[f.paso].responsable, f => f.dias,
]
const ENCABEZADOS = ['Fecha', 'Viaje', 'Solicitud', 'Cliente', 'Distrito', 'Placa', 'Conductor', 'Qué falta', 'Packing List', 'Guía', 'Responsable', 'Días']
const OPCIONES = { clientes: [], transportistas: [], regiones: [] }

/** Lista única de documentos pendientes: cada servicio una sola vez, en el paso que le falta, con un responsable y una
 *  acción. Las acciones son las de siempre (asignar, subir, validar, adjuntar, resolver, recibir el cargo). */
export function DocumentosPendientes() {
  const supabase = useMemo(() => createClient(), [])
  const { canRead, isLoaded } = usePermissions()
  const router = useRouter(), params = useSearchParams()
  const servicio = params.get('servicio')
  const [datos, setDatos] = useState<PendientesListado | null>(null), [error, setError] = useState(''), [cargando, setCargando] = useState(true)
  const [paso, setPaso] = useState<PasoPendiente | null>(null), [resp, setResp] = useState<Responsable | ''>('')
  const [edad, setEdad] = useState<Antiguedad>('RECIENTES'), [texto, setTexto] = useState(''), [resueltos, setResueltos] = useState(false)
  const [abierta, setAbierta] = useState<string | null>(null), [detalle, setDetalle] = useState<ServicioDoc | null>(null), [ocupada, setOcupada] = useState<string | null>(null)
  const [enlazado, setEnlazado] = useState<ServicioDoc | null>(null)
  const [revision, setRevision] = useState<DeliveryReviewTarget | null>(null), [resolver, setResolver] = useState<PendienteDoc | null>(null), [packing, setPacking] = useState<PendienteDoc | null>(null)
  const [retorno, setRetorno] = useState<GuiaRetornable[] | null>(null), [evidencia, setEvidencia] = useState<{ servicio: ServicioDoc; guia: ServicioGuia } | null>(null)
  const [incidencia, setIncidencia] = useState<ServicioGuia | null>(null), [editar, setEditar] = useState<GuiaDoc | null>(null)
  const leeDocumentario = canRead('documentario')

  const consulta = useRef(0)
  const cargar = useCallback(async () => {
    const n = ++consulta.current
    setCargando(true)
    const { data, error: e } = await supabase.rpc('documentos_pendientes')
    if (n !== consulta.current) return
    if (e) setError(`No se pudo cargar la lista: ${errorMessage(e)}`); else { setError(''); setDatos(data as PendientesListado) }
    setCargando(false)
  }, [supabase])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargar() }, [cargar])

  const traerServicio = useCallback(async (requestId: string): Promise<ServicioDoc | null> => {
    const { data, error: e } = await supabase.rpc('guias_doc_servicios', { p_filtros: { request_id: requestId } })
    if (e) { toast.error(errorMessage(e)); return null }
    return (data as ServiciosListado).filas[0] ?? null
  }, [supabase])
  // ?servicio=<request_id>: enlace desde Guías y Documentos; se muestra aunque el viaje siga en curso y no esté en la lista
  useEffect(() => {
    if (!servicio || !isLoaded || !leeDocumentario) return
    let vigente = true
    void traerServicio(servicio).then(s => { if (vigente) { setEnlazado(s); if (!s) toast.error('No se encontró el servicio del enlace') } })
    return () => { vigente = false }
  }, [servicio, isLoaded, leeDocumentario, traerServicio])

  const refrescar = async () => {
    void cargar()
    const [a, b] = await Promise.all([detalle ? traerServicio(detalle.request_id) : null, enlazado ? traerServicio(enlazado.request_id) : null])
    if (a) setDetalle(a)
    if (b) setEnlazado(b)
  }
  const cerrarEnlace = () => { setEnlazado(null); router.replace('/despacho/revision-cierres', { scroll: false }) }

  const filas = useMemo(() => datos?.filas ?? [], [datos])
  const q = texto.trim().toLocaleLowerCase('es-PE')
  const base = useMemo(() => filas.filter(f => enAntiguedad(f, edad) && (!resp || PASOS[f.paso].responsable === resp)
    && (!q || [f.cliente, f.ot, f.solicitud, f.viaje, f.placa, f.conductor, f.distrito, ...f.guias].join(' ').toLocaleLowerCase('es-PE').includes(q))), [filas, edad, resp, q])
  const visibles = useMemo(() => paso ? base.filter(f => f.paso === paso) : base, [base, paso])
  const pg = usePagination(visibles, 'documentos-pendientes', (f, c) => COLS[c - 1]?.(f) ?? null)
  const antiguos = filas.filter(f => enAntiguedad(f, 'ANTIGUOS')).length
  const activos = !!(paso || resp || q || edad !== 'RECIENTES')

  const desplegar = async (f: PendienteDoc) => {
    const k = clave(f)
    if (abierta === k) { setAbierta(null); return }
    setAbierta(k); setDetalle(null)
    if (leeDocumentario) { setOcupada(k); setDetalle(await traerServicio(f.request_id)); setOcupada(null) }
  }
  const retornable = (s: ServicioDoc, g: ServicioGuia): GuiaRetornable => ({ guia_key: g.guia_key, guia: g.guia, fecha: g.fecha, cliente: s.cliente, dispatch_id: s.dispatch_id })
  const objetivo = (f: PendienteDoc): DeliveryReviewTarget => ({ dispatch_id: f.dispatch_id, request_id: f.request_id, ot_code: f.ot || '', request_number: f.solicitud || '', plate: f.placa || '', delivery_address: f.direccion || '' })

  const actuar = async (f: PendienteDoc) => {
    if (f.paso === 3 || (f.paso === 5 && esRechazo(f))) { setRevision(objetivo(f)); return }
    if (f.paso === 5) { setResolver(f); return }
    if (f.paso === 4) { setPacking(f); return }
    const k = clave(f)
    setOcupada(k)
    const s = await traerServicio(f.request_id)
    setOcupada(null)
    if (!s) return
    const pendientes = s.guias.filter(g => g.retorno_estado === 'PENDIENTE')
    if (f.paso === 6 && pendientes.length) { setRetorno(pendientes.map(g => retornable(s, g))); return }
    // Una sola guía por subir: directo a la carga. Si hay varias (o ninguna admite carga), se elige en el panel del servicio
    const subibles = s.guias.filter(g => g.evidencia.subir.permitido && ['SIN_EVIDENCIA', 'OBSERVADA'].includes(g.evidencia.estado))
    if (f.paso === 2 && subibles.length === 1) { setEvidencia({ servicio: s, guia: subibles[0] }); return }
    setAbierta(k); setDetalle(s)
  }
  const abrirEditor = async (g: ServicioGuia) => { try { setEditar(await cargarGuia(supabase, g)) } catch (e) { toast.error(errorMessage(e)) } }
  const panel = (s: ServicioDoc) => <GuiasServicioDetalle servicio={s} canWrite={!!datos?.puede_documentos} onChanged={() => void refrescar()}
    onRetorno={g => setRetorno([retornable(s, g)])} onIncidencia={setIncidencia} onEditar={g => void abrirEditor(g)} onEvidencia={g => setEvidencia({ servicio: s, guia: g })} />
  const listo = (cerrar: () => void) => () => { cerrar(); void refrescar() }

  return <div className="min-w-0 space-y-3">
    <PageHeader showTitle title="Documentos pendientes" description="Cada servicio aparece una sola vez, en el paso que le falta. Al completarlo pasa solo al siguiente."
      actions={<><button type="button" onClick={() => setResueltos(v => !v)} aria-pressed={resueltos} className="h-10 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">{resueltos ? 'Volver a pendientes' : 'Cierres resueltos'}</button>
        <button type="button" onClick={() => void refrescar()} disabled={cargando} className="inline-flex h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50"><RefreshCw aria-hidden className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />Actualizar</button></>} />
    {error && <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {enlazado && <section aria-label="Servicio del enlace" className="overflow-hidden rounded-jrm border border-[#B9CDE2] bg-white shadow-jrm-card">
      <div className="flex flex-wrap items-center gap-2 bg-[#E3ECF5] px-3 py-2 text-sm text-[#1F4A73]"><b>{enlazado.request_number}</b>{enlazado.ot && ` · OT ${enlazado.ot}`} · {enlazado.cliente}
        <button type="button" onClick={cerrarEnlace} className="ml-auto font-semibold underline hover:no-underline">Cerrar y ver toda la lista</button></div>{panel(enlazado)}</section>}

    {resueltos ? <CierresResueltos /> : <>
      <div role="group" aria-label="Pasos (filtran la lista)" className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">{PASOS_ORDEN.map(p => <button key={p} type="button" aria-pressed={paso === p} onClick={() => setPaso(v => v === p ? null : p)}
        className={`rounded-jrm border bg-white px-3 py-2 text-left shadow-jrm-card hover:bg-[#FAF9F7] ${paso === p ? 'border-[#1F1D1B] ring-1 ring-[#1F1D1B]' : 'border-jrm-line'}`}>
        <span className="block text-xl font-bold tabular-nums text-[#1F1D1B]">{datos ? base.filter(f => f.paso === p).length : '—'}</span><span className="block text-xs text-[#5E5954]">{p}. {PASOS[p].titulo}</span></button>)}</div>
      <FilterToolbar label="Filtros de pendientes" onClear={activos ? () => { setPaso(null); setResp(''); setTexto(''); setEdad('RECIENTES') } : undefined}>
        <FilterField label="Buscar" className="min-w-52 flex-1 basis-56"><span className="relative block"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-[#8A847E]" />
          <input value={texto} onChange={e => setTexto(e.target.value)} placeholder="OT, cliente, guía, viaje o placa" className={`${filterControl} pl-9`} /></span></FilterField>
        <FilterField label="Responsable" className="w-56"><select value={resp} onChange={e => setResp(e.target.value as Responsable | '')} className={filterControl}><option value="">Todos</option><option>Asistente Documentario</option><option>Supervisor de Transporte</option></select></FilterField>
        <FilterField label="Antigüedad" className="w-60"><select value={edad} onChange={e => setEdad(e.target.value as Antiguedad)} className={filterControl}>
          <option value="RECIENTES">Últimos {DIAS_RECIENTE} días ({filas.length - antiguos})</option><option value="ANTIGUOS">Más de {DIAS_RECIENTE} días ({antiguos})</option><option value="TODOS">Todos ({filas.length})</option></select></FilterField>
      </FilterToolbar>
      {edad === 'RECIENTES' && antiguos > 0 && <p role="status" className="text-sm text-[#7A3F0D]">Hay {antiguos} servicios de más de {DIAS_RECIENTE} días que no se muestran aquí. <button type="button" onClick={() => setEdad('ANTIGUOS')} className="font-semibold underline hover:no-underline">Ver los antiguos</button></p>}

      <section aria-label="Servicios pendientes" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
        {!datos ? (error ? null : <p role="status" className="flex justify-center p-10"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando pendientes…</span></p>)
          : !visibles.length ? <p className="p-8 text-center text-sm text-[#6B655F]">{activos ? 'Ningún servicio con estos filtros.' : 'No hay documentos pendientes en este período.'}</p>
          : <><div className="overflow-x-auto [container-type:inline-size]"><DataTable dense onSortChange={pg.onSortChange} className="w-full min-w-[98rem] text-xs">
            <caption className="sr-only">Servicios con documentos pendientes: paso, responsable, días y acción</caption>
            <thead><tr><th scope="col" className="w-9"><span className="sr-only">Desplegar</span></th>{ENCABEZADOS.map(h => <th key={h} scope="col" className="whitespace-nowrap">{h}</th>)}<th scope="col" className="sticky right-0 z-10 bg-[#FAF9F7]">Acción</th></tr></thead>
            <tbody>{pg.pageRows.map(f => {
              const k = clave(f), abiertaAqui = abierta === k, puede = !!datos && puedeActuar(f, datos), otro = f.paso === 4 && !f.faltantes.includes('PACKING_LIST')
              return <Fragment key={k}>
                <tr className={`border-t border-[#EFECE8] ${abiertaAqui ? 'bg-[#F3F1EE]' : ''}`}>
                  <td className="p-2"><button type="button" aria-expanded={abiertaAqui} aria-label={`${abiertaAqui ? 'Ocultar' : 'Ver'} el detalle de ${f.solicitud ?? 'servicio'}`} onClick={() => void desplegar(f)} className="grid h-7 w-7 place-items-center rounded-md hover:bg-[#EFECE8]"><ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${abiertaAqui ? 'rotate-180' : ''}`} /></button></td>
                  <td className="whitespace-nowrap p-2" title={fechaPe(f.fecha)}>{fechaPe(f.fecha).replace(/\/20(\d\d)$/, '/$1')}</td>
                  <td className="whitespace-nowrap p-2">{f.viaje || '—'}</td>
                  <td className="whitespace-nowrap p-2"><strong className="text-[#1F1D1B]">{f.solicitud || '—'}</strong>{f.ot ? ` · OT ${f.ot}` : ''}</td>
                  <td className="w-[45%] max-w-0 p-2"><span className="block truncate" title={f.cliente || undefined}>{f.cliente || '—'}</span></td>
                  <td className="whitespace-nowrap p-2">{f.distrito || '—'}</td>
                  <td className="whitespace-nowrap p-2">{f.placa || '—'}</td>
                  <td className="w-1/4 max-w-0 p-2"><span className="block truncate" title={f.conductor || undefined}>{f.conductor || (f.placa ? '—' : 'Recojo por el cliente')}</span></td>
                  <td className="w-[30%] max-w-0 p-2"><span className="flex items-center gap-1.5"><span className="truncate font-semibold text-[#1F1D1B]" title={`Paso ${f.paso} de 6: ${queFalta(f)}`}>{f.paso}. {faltaPrincipal(f)}</span>
                    {f.sin_aprobacion && f.paso <= 5 && <span title="Falta aprobar el importe de su OC, OS o RQ: no se podrá validar la entrega hasta entonces." className="shrink-0 rounded-full bg-[#F9E3E1] px-2 py-0.5 font-semibold text-[#8C1D18]">Importe sin aprobar</span>}</span></td>
                  <td className="whitespace-nowrap p-2">{f.faltantes.includes('PACKING_LIST') ? <span className="rounded-full bg-[#FBEBD9] px-2 py-0.5 font-semibold text-[#7A3F0D]">Falta</span> : <span className="text-[#6B655F]">—</span>}</td>
                  <td className="whitespace-nowrap p-2" title={f.guias.join(', ') || undefined}>{f.guias[0] || '—'}{f.guias.length > 1 ? ` +${f.guias.length - 1}` : ''}</td>
                  <td className="whitespace-nowrap p-2" title={PASOS[f.paso].responsable}>{PASOS[f.paso].responsable.replace('Asistente', 'Asist.').replace('Supervisor', 'Sup.')}</td>
                  <td className="p-2"><StatusBadge tone={(f.dias ?? 0) > DIAS_RECIENTE ? 'danger' : (f.dias ?? 0) > 3 ? 'warning' : 'neutral'}>{f.dias ?? '—'}</StatusBadge></td>
                  <td className={`sticky right-0 p-2 ${abiertaAqui ? 'bg-[#F3F1EE]' : 'bg-white'}`}><span className="flex items-center gap-1.5 whitespace-nowrap">
                    {!puede ? <span className="text-[#6B655F]">Le toca a otro rol</span>
                      : otro ? <Link href={documentaryHref(f.dispatch_id)} className={`${boton} bg-jrm-navy text-white hover:bg-jrm-navy-dark`}>Resolver en Torre</Link>
                      : <button type="button" disabled={ocupada === k} onClick={() => void actuar(f)} className={`${boton} bg-jrm-navy text-white hover:bg-jrm-navy-dark`}>{ocupada === k && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}{PASOS[f.paso].accion}</button>}
                    {f.revision_id && f.paso !== 5 && datos?.puede_validar && <button type="button" onClick={() => setResolver(f)} className={`${boton} border border-[#C9C4BE] bg-white text-[#1F1D1B] hover:bg-[#F5F4F2]`}>No se entregó</button>}
                  </span></td>
                </tr>
                {abiertaAqui && <tr><td colSpan={14} className="p-0"><div className="sticky left-0 w-[100cqw]">{f.sin_aprobacion && f.paso <= 5 && <p className="px-3 pt-2 text-xs text-[#8C1D18]">Falta aprobar el importe de su OC, OS o RQ: no se podrá validar la entrega hasta entonces.</p>}{detalle ? panel(detalle) : ocupada === k ? <p role="status" className="p-3 text-xs text-[#6B655F]">Cargando el servicio…</p>
                  : <p className="p-3 text-xs text-[#6B655F]">{f.direccion || 'Sin dirección registrada'}. <Link href={`/torre-control?despacho=${f.dispatch_id}`} className="font-semibold text-[#1F5C99] hover:underline">Ver el viaje en Torre de Control</Link></p>}</div></td></tr>}
              </Fragment>
            })}</tbody></DataTable></div>
            <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="servicios" compact /></>}
      </section>
    </>}

    <DeliveryReview row={revision} onClose={() => setRevision(null)} onChanged={() => void refrescar()} />
    {resolver && <ResolverCierreModal fila={resolver} onClose={() => setResolver(null)} onDone={listo(() => setResolver(null))} />}
    {packing && <PackingPendienteModal fila={packing} onClose={() => setPacking(null)} onDone={listo(() => setPacking(null))} />}
    {retorno && <GuiasRetornoModal guias={retorno} onClose={() => setRetorno(null)} onDone={listo(() => { setRetorno(null); setEditar(null) })} />}
    {evidencia && <GuiasEvidenciaModal servicio={evidencia.servicio} guia={evidencia.guia} onClose={() => setEvidencia(null)} onDone={listo(() => setEvidencia(null))} />}
    {incidencia && <GuiasIncidenciaModal guia={incidencia} onClose={() => setIncidencia(null)} onDone={listo(() => setIncidencia(null))} />}
    {editar && <GuiasEditor guia={editar} opciones={OPCIONES} canWrite={!!datos?.puede_documentos} existe={() => false} onClose={() => setEditar(null)}
      onSaved={listo(() => setEditar(null))} onChanged={() => void refrescar()} onRetorno={g => setRetorno([g])} />}
  </div>
}
