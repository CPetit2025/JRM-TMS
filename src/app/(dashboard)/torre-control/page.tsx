"use client"
import { fetchServiceTypes } from '@/lib/request-service'
import { PageHeader } from '@/components/ui/page-header'
import Link from 'next/link'
import { dispatchStatusLabel, isDispatchStatusGroup } from '@/lib/dispatch-status'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { Truck, Search, MapPin, Share2, AlertTriangle } from 'lucide-react'
import { FilterToolbar, FilterField, filterControl } from '@/components/ui/filter-toolbar'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { Modal } from '@/components/ui/modal'
import { usePermissions } from '@/hooks/usePermissions'
import { DeliveryTable } from '@/components/delivery/DeliveryTable'
import { DeliveryReview } from '@/components/delivery/DeliveryReview'
import { AddRouteService } from '@/components/despacho/AddRouteService'
import { TerceroAvanceModal } from '@/components/despacho/Tercero'
import { documentNumbersByStop, filterDeliveries, numeroGuia, type DeliveryRow } from '@/lib/delivery'
import { ReportarFallaButton } from '@/components/mantenimiento/ReportarFalla'
import { TrackingPortalManager } from '@/components/tracking/TrackingPortalManager'
import { TransportWorkflow } from '@/components/transport/TransportWorkflow'
import { DispatchExecutionActions } from '@/components/transport/DispatchExecutionActions'
import { DispatchCrewUnloading } from '@/components/despacho/DispatchCrewUnloading'
import { DispatchFreightStages } from '@/components/despacho/DispatchFreightStages'
import { EvidenceGallery } from '@/components/evidence/EvidenceGallery'
import { ConfirmarContenido, ContentBadge, useRequestContent } from '@/components/despacho/ContenidoDespacho'
import { RouteShareModal } from '@/components/despacho/RouteShareModal'
import { RouteForkliftInfo } from '@/components/despacho/RouteForkliftInfo'
import { RouteCrewDetails } from '@/components/despacho/RouteCrewDetails'
import { ManualOperationalCloseButton } from '@/components/despacho/ManualOperationalCloseButton'
import { ErpGuiasResumenCard, ErpOtReferencia } from '@/components/erp/ErpReferencia'
import { ProgrammingNotes } from '@/components/despacho/programar-ruta/ProgrammingNotes'
import { DispatchDetailModal } from '@/components/despacho/detalle/DispatchDetailModal'
import { EconomicClosurePanel } from '@/components/despacho/EconomicClosurePanel'
import { DispatchDocumentarySettlement } from '@/components/documentos/DispatchDocumentarySettlement'
import { closureStage, ServiceClosure, type ClosureChecks } from '@/components/despacho/ServiceClosure'
import { shipmentUnit } from '@/lib/shipment-change'
import { SuspendDispatchDialog } from '@/components/despacho/FalseFreight'
import { canAddRouteService } from '@/lib/route-assignment'

interface DispatchRequest {
  transport_request_id: string
  status: string
  transport_requests: {
    request_number: string
    pickup_address: string
    delivery_address: string
    requester_name: string
  }
}

interface Dispatch {
  id: string
  dispatch_number: string
  driver_name: string
  vehicle_plate: string
  status: string
  modalidad?: string
  estimated_distance_km: number
  scheduled_departure: string
  dispatch_requests?: DispatchRequest[]
  dispatch_events?: { event_type: string, description: string, created_at: string, created_by: string }[]
  maintenance_alerts?: { id: string, severity: string, description: string, status: string }[]
  contract_codes?: string[]
  responsible_names?: string[]
}

const STATUS_BADGE = {
  'PROGRAMADO': 'bg-slate-100 text-slate-700 border-slate-200',
  'EN_CURSO': 'bg-[#1F1D1B]/10 text-[#1F1D1B] border-[#1F1D1B]/20',
  'EN RUTA': 'bg-[#1F1D1B]/10 text-[#1F1D1B] border-[#1F1D1B]/20',
  'ESPERANDO_AUTORIZACION': 'bg-orange-50 text-orange-700 border-orange-200',
  'RETORNO': 'bg-indigo-50 text-indigo-700 border-indigo-200',
  'LIQUIDADO': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'ENTREGADO': 'bg-emerald-50 text-emerald-700 border-emerald-200'
} as Record<string, string>

  const getLatestEvent = (events: NonNullable<Dispatch['dispatch_events']>) => {
    if (!events || events.length === 0) return null;
    return [...events].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
  }

  const hasAlertEvent = (events: NonNullable<Dispatch['dispatch_events']>, maintenance_alerts?: Dispatch['maintenance_alerts']) => {
    if (maintenance_alerts && maintenance_alerts.length > 0) return true;
    if (!events || events.length === 0) return false;
    // Buscamos si en las últimas 12 horas hubo una alerta que no haya sido resuelta (para simplificar, si el último evento es alerta)
    const latest = getLatestEvent(events);
    return latest && (latest.event_type === 'INCIDENCIA' || latest.event_type === 'RETRASO' || latest.event_type === 'DESVIO');
  }


export default function TorreControlPage() {
  const supabase = useMemo(() => createClient(), [])
  const { role, isLoaded, canRead, canWrite } = usePermissions()
  const [rows, setRows] = useState<DeliveryRow[]>([])
  const [review, setReview] = useState<DeliveryRow | null>(null)
  const [thirdId, setThirdId] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Dispatch | null>(null)
  const [addServiceId, setAddServiceId] = useState<string | null>(null)
  const canAddService = canWrite('despacho') && ['admin', 'supervisor de transporte'].includes(role)
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null)
  const [loadError, setLoadError] = useState('')
  const fetchVersion = useRef(0)
  const [dispatches, setDispatches] = useState<Dispatch[]>([])
  // Estado documentario de los despachos programados (bandeja del Asistente Documentario)
  const [loading, setLoading] = useState(true)
  const [selectedDispatch, setSelectedDispatch] = useState<Dispatch | null>(null)
  const requestedDispatch = useRef<string | null>(null)
  const requestedProvider = useRef(false)
  // ?despacho=<id>&revisar=<solicitud>: abre directamente la guía y conformidad por validar (enlace de JRM IA)
  const requestedReview = useRef<string | null>(null)
  // ?liquidar=economica|documentaria (direcciones anteriores de Costos por ruta y de Documentación pendiente): abre esa liquidación del viaje
  const [liquidate, setLiquidate] = useState<{ id: string; what: string } | null>(null)
  // Liquidaciones abiertas desde «Toda la ruta», encima del detalle (sin salir de la ventana)
  const [routePanel, setRoutePanel] = useState<{ id: string; what: 'economico' | 'documentos' } | null>(null)

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('jrm:context', { detail: selectedDispatch ? { dispatchId: selectedDispatch.id } : {} }))
  }, [selectedDispatch])
  
  // Filters
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState('ACTIVOS')
  const [dateFilter, setDateFilter] = useState('')
  const [onlyAlerts, setOnlyAlerts] = useState(false)
  // Cierre del servicio de las rutas cerradas (dispatch_closure_status): filtra lo pendiente de liquidar o listo para cerrar
  const [closure, setClosure] = useState<Record<string, ClosureChecks>>({})
  const [closureFilter, setClosureFilter] = useState('')
  const [responsibleFilter, setResponsibleFilter] = useState('')
  const [responsibles, setResponsibles] = useState<Array<{ user_id: string, full_name: string }>>([])

  const [portalOpen, setPortalOpen] = useState(false)
  const [contentId, setContentId] = useState<string | null>(null)
  const [shareRoutes, setShareRoutes] = useState<string[]>([])

  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const estado = query.get('estado')
    if (estado && (['ACTIVOS', 'HISTORIAL', 'TODOS', 'PROGRAMADO'].includes(estado) || isDispatchStatusGroup(estado))) {
      const timer = window.setTimeout(() => setStatusFilter(estado), 0)
      if (!query.get('despacho')) return () => window.clearTimeout(timer)
    }
    const id = query.get('despacho')
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return
    requestedDispatch.current = id
    requestedProvider.current = query.get('proveedor') === '1'
    const revisar = query.get('revisar')
    requestedReview.current = revisar && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(revisar) ? revisar : null
    const timer = window.setTimeout(() => {
      setStatusFilter('TODOS')
      const what = query.get('liquidar')
      if (what === 'economica' || what === 'documentaria') setLiquidate({ id, what })
      const day = query.get('fecha')
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) setDateFilter(day)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])

  const fetchDispatches = useCallback(async () => {
    const version = ++fetchVersion.current
    try {
      setLoading(true)
      const { data, error } = await supabase.rpc('get_tower_dispatches', {
        p_date: dateFilter || null,
        p_responsible: responsibleFilter || null,
        p_status: statusFilter,
      })
      if (error) throw error
      const list = (data || []) as Dispatch[]
      const ids = list.map(d => d.id)
      const closedIds = list.filter(d => ['LIQUIDADO', 'CERRADO'].includes(d.status)).map(d => d.id).slice(0, 500)
      // En paralelo (antes iban en serie): filas de entrega, GR / Nota de Despacho, números del Asistente Documentario y cierre
      const [{ data: deliveries, error: rowError }, { data: docs }, { data: refs }, { data: closureData }] = await Promise.all([
        supabase.rpc('delivery_tracking_rows', { p_dispatches: ids }),
        // Sin acceso a esos documentos, la columna usa la guía de entrega
        ids.length ? supabase.from('dispatch_documents').select('dispatch_id, transport_request_id, doc_type, document_number')
          .in('dispatch_id', ids).in('doc_type', ['GUIA_REMISION', 'NOTA_DESPACHO']).is('voided_at', null) : Promise.resolve({ data: [] }),
        ids.length ? supabase.rpc('get_dispatch_document_references_batch', { p_dispatches: ids }) : Promise.resolve({ data: [] }),
        closedIds.length ? supabase.rpc('dispatch_closure_status', { p_dispatch_ids: closedIds }) : Promise.resolve({ data: null }),
      ])
      if (rowError) throw rowError
      const types = await fetchServiceTypes(supabase, ((deliveries || []) as DeliveryRow[]).map(r => r.request_id))
      const numbers = documentNumbersByStop([...(docs || []), ...((refs || []) as { dispatch_id: string; request_id: string; doc_type: string; document_number: string }[])])
      if (version !== fetchVersion.current) return
      setClosure(closureData?.success ? closureData.rows : {})
      setDispatches(list); setSelectedDispatch(current => current ? list.find(item => item.id === current.id) || null : null); setRows(((deliveries || []) as DeliveryRow[]).map(r => { const n = numbers.get(`${r.dispatch_id}/${r.request_id}`); return { ...r, ...types.get(r.request_id), guide_number: [...new Set([numeroGuia(r.guide_number), ...(n?.guide || '').split(' · ')].filter(Boolean))].join(' · ') || null, note_number: n?.note || null } })); setRefreshedAt(new Date().toISOString()); setLoadError('')
      if (requestedDispatch.current) {
        const selected = list.find(item => item.id === requestedDispatch.current)
        if (selected) {
          const reviewRow = requestedReview.current ? ((deliveries || []) as DeliveryRow[]).find(row => row.dispatch_id === selected.id && row.request_id === requestedReview.current) : undefined
          requestedReview.current = null
          if (reviewRow) setReview(reviewRow)
          else if (requestedProvider.current && (selected.modalidad === 'TERCERO' || ((deliveries || []) as DeliveryRow[]).some(row => row.dispatch_id === selected.id && row.modalidad === 'TERCERO')) && canWrite('despacho')) setThirdId(selected.id)
          else setSelectedDispatch(selected)
          requestedDispatch.current = null
        }
      }
    } catch (err) {
      if (version === fetchVersion.current) setLoadError('No se pudo actualizar la torre de control: ' + errorMessage(err))
    } finally {
      if (version === fetchVersion.current) setLoading(false)
    }
  }, [dateFilter, responsibleFilter, statusFilter, supabase, canWrite])

  useEffect(() => {
    if (!isLoaded) return
    const timer = window.setTimeout(() => void fetchDispatches(), 0)
    return () => window.clearTimeout(timer)
  }, [isLoaded, fetchDispatches, supabase])

  useEffect(() => {
    if (!isLoaded) return
    void supabase.rpc('get_tower_responsibles').then(({ data, error }) => {
      if (!error) setResponsibles((data || []) as Array<{ user_id: string, full_name: string }>)
    })
  }, [isLoaded, supabase])

  useEffect(() => {
    const channel = supabase.channel('torre_control_changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dispatches' }, () => {
        fetchDispatches()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dispatch_events' }, () => {
        fetchDispatches()
      })
      .subscribe()

    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void fetchDispatches() }, 15000)
    return () => { void supabase.removeChannel(channel); window.clearInterval(timer) }
  }, [isLoaded, fetchDispatches, supabase])

  const formatDate = (isoStr: string) => {
    if (!isoStr) return '-'
    const d = new Date(isoStr)
    return d.toLocaleString('es-PE', {
      timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    })
  }

  const content = useRequestContent([...new Set(rows.slice(0, 300).map(r => r.request_id).filter(Boolean))])

  // Derived state for KPIs and Filters
  const { filteredDispatches, kpis } = useMemo(() => {
    let kpiProgramados = 0
    let kpiEnCurso = 0
    let kpiCompletados = 0
    let kpiAlertas = 0

    const filtered = dispatches.filter(d => {
      // Calculate KPIs (independently of search term, but dependent on loaded data)
      if (d.status === 'PROGRAMADO') kpiProgramados++
      if (d.status === 'EN_CURSO' || d.status === 'EN RUTA' || d.status === 'RETORNO') kpiEnCurso++
      if (['ENTREGADO', 'LIQUIDADO', 'CERRADO'].includes(d.status)) kpiCompletados++
      
      const isAlert = hasAlertEvent(d.dispatch_events || [], d.maintenance_alerts)
      if (isAlert && d.status !== 'LIQUIDADO' && d.status !== 'ENTREGADO') kpiAlertas++

      // Apply Filters
      if (onlyAlerts && !isAlert) return false
      if (closureFilter && closureStage(closure[d.id]) !== closureFilter) return false

      const searchLower = searchTerm.toLowerCase()
      if (searchTerm && !(
        d.vehicle_plate.toLowerCase().includes(searchLower) ||
        (d.driver_name || '').toLowerCase().includes(searchLower) ||
        d.dispatch_number.toLowerCase().includes(searchLower) ||
        filterDeliveries(rows.filter(row => row.dispatch_id === d.id), searchTerm, '', '').length > 0
      )) {
        return false
      }

      return true
    })

    return { filteredDispatches: filtered, kpis: { kpiProgramados, kpiEnCurso, kpiCompletados, kpiAlertas } }
  }, [dispatches, rows, searchTerm, onlyAlerts, closure, closureFilter])


  const getStatusBadge = (status: string, pendingEvidence = 0) => {
    const defaultStyle = 'bg-slate-50 text-slate-600 border-slate-200'
    const style = pendingEvidence > 0 ? 'bg-amber-50 text-amber-800 border-amber-300' : STATUS_BADGE[status] || defaultStyle
    return (
      <span className={`inline-block whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${style}`}>
        {(l => l.charAt(0) + l.slice(1).toLowerCase())(dispatchStatusLabel(status))}{pendingEvidence > 0 && ` · sustento pendiente (${pendingEvidence})`}
      </span>
    )
  }

  // Expediente de la ruta completa: en su propia ventana (enlace directo) o como pestaña «Toda la ruta» del detalle
  const routeFile = (dispatch: Dispatch, done: () => void) => (
          <div className="space-y-6">
            {/* Resumen de la ruta */}
            <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50 p-5 sm:grid-cols-2 xl:grid-cols-5">
              <div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">N.º despacho</p><p className="mt-1 text-lg font-bold text-jrm-navy">{dispatch.dispatch_number}</p><p className="mt-1 text-xs text-slate-500">{dispatch.dispatch_requests?.length || 0} servicio(s)</p></div>
              <div className="flex-1 min-w-[150px]">
                <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Unidad de Transporte</p>
                <div className="flex items-center gap-2 mt-1">
                  <div className="p-1.5 bg-white rounded shadow-sm border border-slate-100">
                    <Truck className="w-4 h-4 text-[#1F1D1B]" />
                  </div>
                  <p className="font-bold text-slate-800 text-lg">{shipmentUnit({ plate: dispatch.vehicle_plate, modalidad: dispatch.modalidad, driver_name: dispatch.driver_name }) || dispatch.vehicle_plate}</p>
                </div>
              </div>
              <div className="flex-1 min-w-[150px]">
                <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Operador (Conductor)</p>
                <p className="font-semibold text-slate-700 mt-1.5">{dispatch.driver_name}</p>
              </div>
              <div className="flex-1 min-w-[150px]">
                <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Estado Logístico</p>
                <div className="mt-1.5">{getStatusBadge(dispatch.status, closure[dispatch.id]?.operativo.sustento_pendiente || 0)}</div>
              </div>
              <div className="flex-1 min-w-[150px]">
                <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Salida Programada</p>
                <p className="font-semibold text-slate-700 mt-1.5">{formatDate(dispatch.scheduled_departure)}</p>
              </div>
            </div>
            <ProgrammingNotes dispatchId={dispatch.id} />

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="mb-3 font-bold text-slate-800">Acciones operativas</h3>
              <div className="flex flex-wrap gap-2">
              <ManualOperationalCloseButton dispatchId={dispatch.id} dispatchNumber={dispatch.dispatch_number} status={dispatch.status} thirdParty={isThirdParty(dispatch.id)} onClosed={() => { done(); void fetchDispatches() }} />
              {dispatch.status === 'CIERRE_OPERATIVO' && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">La ruta tiene cierre operativo. Las guías, conformidades y la liquidación financiera conservan su estado; consulta el motivo y el responsable en la bitácora.</p>}
              {canAddService && ['PROGRAMADO', 'EN_CURSO', 'EN RUTA'].includes(dispatch.status) && dispatch.vehicle_plate !== 'EXTERNO' && <button type="button" onClick={() => setAddServiceId(dispatch.id)} className="min-h-11 rounded-lg bg-jrm-navy px-4 text-sm font-semibold text-white">Agregar servicio a la ruta</button>}
              <DispatchExecutionActions dispatch={{ ...dispatch, modalidad: rows.find(row => row.dispatch_id === dispatch.id)?.modalidad || dispatch.modalidad }} onChanged={async () => { done(); await fetchDispatches() }} />
              {canWrite('despacho') && (dispatch.modalidad === 'TERCERO' || rows.some(row => row.dispatch_id === dispatch.id && row.modalidad === 'TERCERO')) && <button onClick={() => setThirdId(dispatch.id)} className="min-h-11 rounded-lg border border-violet-200 px-4 text-sm font-semibold text-violet-700">Compartir acceso GR · tercero</button>}
              {['documentario', 'packing-list', 'planificacion'].some(module => canRead(module)) && dispatch.status !== 'PROGRAMADO' && <button type="button" onClick={() => setRoutePanel({ id: dispatch.id, what: 'documentos' })} className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 text-sm font-semibold text-[#1F1D1B]">Documentos del servicio</button>}
              {['documentario', 'packing-list', 'planificacion'].some(module => canRead(module)) && dispatch.status === 'PROGRAMADO' && <Link href={`/despacho/documentos?despacho=${dispatch.id}&vista=${dispatch.status === 'PROGRAMADO' ? 'salida' : 'historial'}&desde=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(dispatch.scheduled_departure))}`} className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 text-sm font-semibold text-[#1F1D1B]">Documentos del servicio</Link>}
              {canWrite('despacho') && dispatch.status === 'PROGRAMADO' && <button type="button" onClick={() => setCancelTarget(dispatch)} className="min-h-11 rounded-lg border border-red-200 px-4 text-sm font-semibold text-red-700 hover:bg-red-50">Cancelar despacho</button>}
              </div>
            </div>

            <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(18rem,1fr)]">
              <RouteCrewDetails key={`${dispatch.id}/${refreshedAt}`} dispatchId={dispatch.id} />
              <RouteForkliftInfo key={dispatch.id} dispatchId={dispatch.id} />
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">
              {/* OTs Section */}
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h3 className="font-bold text-slate-800 text-sm">Servicios y puntos de la ruta</h3>
                  <span className="bg-slate-100 text-slate-600 px-2.5 py-0.5 rounded-md text-xs font-bold border border-slate-200">
                    {dispatch.dispatch_requests?.length || 0} Asignaciones
                  </span>
                </div>
                
                {(dispatch.contract_codes?.length ?? 0) > 0 && <div className="space-y-2">
                  {[...new Set(dispatch.contract_codes)].map(code => <ErpOtReferencia key={code} ot={code} compact />)}
                </div>}
                {dispatch.dispatch_requests?.length === 0 ? (
                  <div className="text-center py-8 text-slate-400 bg-slate-50 rounded-lg border border-dashed border-slate-200">
                    No hay servicios asociados a esta ruta.
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {dispatch.dispatch_requests?.map((req, idx) => (
                      <div key={idx} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm relative overflow-hidden">
                        <div className="absolute left-0 top-0 bottom-0 w-1 bg-indigo-500"></div>
                        <div className="flex justify-between items-center mb-3 pl-2">
                          <span className="font-black text-slate-800">
                            {req.transport_requests.request_number}
                          </span>
                          <ContentBadge item={content.items[req.transport_request_id]} canConfirm={content.canConfirm} onOpen={setContentId} />
                          <span className="text-[10px] bg-slate-50 text-slate-500 px-2.5 py-1 rounded-md font-bold uppercase tracking-wide border border-slate-200">
                            {req.status}
                          </span>
                        </div>
                        
                        <div className="grid grid-cols-1 gap-3 pl-2 mt-2">
                          <div className="flex gap-3 items-start">
                            <div className="mt-0.5"><MapPin className="w-4 h-4 text-slate-400" /></div>
                            <div>
                              <p className="text-[10px] uppercase font-bold text-slate-400">Origen (Recojo)</p>
                              <p className="text-xs font-semibold text-slate-700 mt-0.5">{req.transport_requests.pickup_address}</p>
                            </div>
                          </div>
                          <div className="flex gap-3 items-start">
                            <div className="mt-0.5"><MapPin className="w-4 h-4 text-[#1F1D1B]" /></div>
                            <div>
                              <p className="text-[10px] uppercase font-bold text-[#1F1D1B]/70">Destino (Entrega)</p>
                              <p className="text-xs font-semibold text-slate-800 mt-0.5">{req.transport_requests.delivery_address}</p>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Timeline Section */}
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h3 className="font-bold text-slate-800 text-sm">Bitácora operativa y telemetría</h3>
                  <span className="bg-slate-100 text-slate-600 px-2.5 py-0.5 rounded-md text-xs font-bold border border-slate-200">
                    {dispatch.dispatch_events?.length || 0} Registros
                  </span>
                </div>
                
                {(!dispatch.dispatch_events || dispatch.dispatch_events.length === 0) ? (
                  <div className="text-center py-8 text-slate-400 bg-slate-50 rounded-lg border border-dashed border-slate-200">
                    Aún no hay reportes de campo para esta operación.
                  </div>
                ) : (
                  <div className="relative pl-4 space-y-6 before:absolute before:inset-0 before:ml-6 before:w-0.5 before:bg-slate-200">
                    {[...dispatch.dispatch_events].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).map((evt, idx) => {
                      const isAlert = evt.event_type === 'INCIDENCIA' || evt.event_type === 'RETRASO' || evt.event_type === 'DESVIO';
                      return (
                        <div key={idx} className="relative flex items-start gap-4">
                          <div className={`relative z-10 flex items-center justify-center w-5 h-5 rounded-full border-4 border-white shadow-sm mt-0.5 ${
                            isAlert ? 'bg-red-500' : 'bg-slate-400'
                          }`}></div>
                          
                          <div className={`flex-1 p-3.5 rounded-xl border shadow-sm ${isAlert ? 'bg-red-50 border-red-100' : 'bg-white border-slate-200'}`}>
                            <div className="flex justify-between items-start mb-1.5">
                              <span className={`font-bold text-xs uppercase tracking-wide ${isAlert ? 'text-red-700' : 'text-slate-700'}`}>
                                {evt.event_type.replaceAll('_', ' ')}
                              </span>
                              <div className="flex flex-col items-end">
                                <span className="text-[10px] font-bold text-slate-500">{new Date(evt.created_at).toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit' })}</span>
                                <span className="text-[9px] text-slate-400">{new Date(evt.created_at).toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: 'short' })}</span>
                              </div>
                            </div>
                            <p className="mb-2 whitespace-pre-wrap break-words text-sm font-medium text-slate-700">{evt.description || 'Registro automático de sistema'}</p>
                            <p className="text-[10px] text-slate-400 font-semibold border-t border-slate-100/50 pt-2">
                              Reportado por: {evt.created_by}
                            </p>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Maintenance Alerts Section */}
                <div className="mt-8 space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                    <h3 className="font-bold text-slate-800 text-sm">Alertas de Mantenimiento</h3>
                    <span className="bg-slate-100 text-slate-600 px-2.5 py-0.5 rounded-md text-xs font-bold border border-slate-200">
                      {dispatch.maintenance_alerts?.length || 0} Pendientes
                    </span>
                  </div>
                  
                  {(!dispatch.maintenance_alerts || dispatch.maintenance_alerts.length === 0) ? (
                    <div className="text-center py-8 text-slate-400 bg-slate-50 rounded-lg border border-dashed border-slate-200">
                      El vehículo se encuentra en óptimas condiciones.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {dispatch.maintenance_alerts.map((alert, idx) => (
                        <div key={idx} className="bg-red-50 border border-red-200 rounded-xl p-4 shadow-sm relative overflow-hidden">
                          <div className="absolute left-0 top-0 bottom-0 w-1 bg-red-500"></div>
                          <div className="flex justify-between items-start mb-2 pl-2">
                            <div className="flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4 text-red-600" />
                              <span className="font-bold text-red-800 text-sm">{alert.severity}</span>
                            </div>
                            <span className="text-[10px] bg-red-100 text-red-700 px-2.5 py-1 rounded-md font-bold uppercase tracking-wide border border-red-200">
                              {alert.status}
                            </span>
                          </div>
                          <p className="text-sm font-medium text-red-900 pl-2 mt-1">{alert.description}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <details className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <summary className="cursor-pointer font-bold text-slate-800">Flete: referencial, acordado y final (consulta)</summary>
              <div className="mt-4"><DispatchFreightStages dispatchId={dispatch.id} readOnly onEconomic={() => setRoutePanel({ id: dispatch.id, what: 'economico' })} /></div>
            </details>
            <details className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <summary className="cursor-pointer font-bold text-slate-800">Asignación de tripulación y costos de descarga</summary>
              <div className="mt-4"><DispatchCrewUnloading dispatchId={dispatch.id} status={dispatch.status} canEdit={canWrite('despacho')} onEconomic={() => setRoutePanel({ id: dispatch.id, what: 'economico' })}
                stops={rows.filter(row => row.dispatch_id === dispatch.id).map(row => ({ request_id: row.request_id, request_number: row.request_number }))} /></div>
            </details>
            <div className="border-t pt-4">
              <EvidenceGallery dispatchId={dispatch.id} title="Evidencias registradas · consulta" />
            </div>
          </div>
  )

  // Igual que dispatch_is_own_unit en la base: placa EXTERNO o modalidad TERCERO no es unidad propia
  const isThirdParty = (id: string) => { const d = dispatches.find(x => x.id === id); return d?.vehicle_plate === 'EXTERNO' || d?.modalidad === 'TERCERO' || rows.some(r => r.dispatch_id === id && r.modalidad === 'TERCERO') }
  return (
    <div className="space-y-3 w-full mx-auto pb-10">
      <PageHeader showTitle title="Torre de control" description="Despachos programados, en ruta y por cerrar" actions={<>
<div className="flex flex-wrap gap-2">
        <ReportarFallaButton />
        {canWrite('despacho') && <button
          onClick={() => setPortalOpen(true)}
          className="flex min-h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-4 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50"
        >
          <Share2 className="w-4 h-4" />
          Compartir con cliente
        </button>}
        </div>
</>} />

      <TransportWorkflow />
      {canWrite('despacho') && <TrackingPortalManager open={portalOpen} onClose={() => setPortalOpen(false)} />}

      <section aria-label="Indicadores" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Programados', value: kpis.kpiProgramados, note: 'Por salir' },
          { label: 'En ruta', value: kpis.kpiEnCurso, note: 'En curso o retornando' },
          { label: 'Entregados o cerrados', value: kpis.kpiCompletados, note: 'En la vista actual' },
          { label: 'Alertas abiertas', value: kpis.kpiAlertas, note: kpis.kpiAlertas > 0 ? 'Requieren atención' : 'Sin alertas', alert: kpis.kpiAlertas > 0 },
        ].map(t => (
          <div key={t.label} className="rounded-lg border border-[#E2DED9] bg-white px-5 py-4">
            <p className="text-[13px] text-[#5E5954]">{t.label}</p>
            <p className={`mt-1 text-[32px] font-semibold leading-tight ${t.alert ? 'text-[#B3261E]' : 'text-[#1F1D1B]'}`}>{t.value}</p>
            <p className={`mt-1 text-[13px] ${t.alert ? 'font-medium text-[#B3261E]' : 'text-[#6B655F]'}`}>{t.note}</p>
          </div>
        ))}
      </section>

      {/* Referencia del ERP (solo lectura): guías del ERP sin ruta, guías de rutas que el ERP no muestra y desfases de fecha */}
      <ErpGuiasResumenCard canOpenErp={['apt', 'apt-carga'].some(module => canRead(module))} />

      <FilterToolbar compact label="Búsqueda y filtros de despachos">
        <label className="relative min-w-0 flex-1 basis-64">
          <span className="sr-only">Buscar despachos</span>
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B655F]" aria-hidden="true" />
          <input type="search" placeholder="Buscar por placa, conductor o N.º de despacho…" value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)} className={`${filterControl} pl-9`} />
        </label>
        <FilterField inline label="Responsable" className="w-64">
          <select value={responsibleFilter} onChange={e => setResponsibleFilter(e.target.value)} className={filterControl}>
            <option value="">Todos</option>
            {responsibles.map(person => <option key={person.user_id} value={person.user_id}>{person.full_name}</option>)}
          </select>
        </FilterField>
        <FilterField inline label="Fecha" className="w-52">
          <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className={filterControl} />
        </FilterField>
        <FilterField inline label="Estado" className="w-72">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={filterControl}>
            <option value="ACTIVOS">Operación activa</option>
            <option value="HISTORIAL">Historial (finalizados)</option>
            <option value="TODOS">Todos los estados</option>
            <option value="PROGRAMADO">Solo programados</option>
            <option value="RUTA">En ruta</option>
            <option value="POR_CERRAR">Cierre documental y financiero pendiente</option>
          </select>
        </FilterField>
        <FilterField inline label="Cierre" className="w-72">
          <select value={closureFilter} onChange={e => { setClosureFilter(e.target.value); if (e.target.value && !['HISTORIAL', 'TODOS'].includes(statusFilter)) setStatusFilter('HISTORIAL') }} className={filterControl}>
            <option value="">Todos</option>
            <option value="LISTO">Listo para el cierre final</option>
            <option value="DOCUMENTARIO">Liquidación documentaria pendiente</option>
            <option value="ECONOMICO">Liquidación económica pendiente</option>
            <option value="CAJA">Gastos de Caja por revisar</option>
            <option value="CERRADO">Servicio cerrado</option>
          </select>
        </FilterField>
        <label className="flex h-10 cursor-pointer items-center gap-2 text-sm text-[#1F1D1B]">
          <input type="checkbox" className="h-4 w-4 accent-[#B3261E]" checked={onlyAlerts} onChange={(e) => setOnlyAlerts(e.target.checked)} />
          Solo alertas
        </label>
      </FilterToolbar>

      {shareRoutes.length > 0 && <RouteShareModal ids={shareRoutes} onClose={() => setShareRoutes([])} />}
      <DeliveryTable showCrewDetails renderContent={row => <ContentBadge iconOnly item={content.items[row.request_id]} canConfirm={content.canConfirm} onOpen={setContentId} />} renderDetail={(shown, { close, select }) => {
        // Fila vigente tras cada actualización; las acciones abren sus flujos actuales y nunca cierran otros procesos
        const row = rows.find(r => r.dispatch_id === shown.dispatch_id && r.request_id === shown.request_id) || shown
        const documentsHref = ['documentario', 'packing-list', 'planificacion'].some(module => canRead(module)) ? `/despacho/documentos?despacho=${row.dispatch_id}&vista=${row.state === 'PROGRAMADO' ? 'salida' : 'historial'}&desde=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(row.scheduled_departure))}` : undefined
        const economicHref = ['cierre-economico', 'despacho', 'documentario'].some(module => canRead(module)) ? `/despacho/documentos/economico?despacho=${row.dispatch_id}` : undefined
        const routeDispatch = dispatches.find(d => d.id === row.dispatch_id)  // pestaña «Toda la ruta» (antes, la ventana aparte del Expediente)
        return <DispatchDetailModal row={row} routeFile={routeDispatch ? routeFile(routeDispatch, close) : undefined} routeRows={rows} onSelect={select} onClose={close} documentsHref={documentsHref} economicHref={economicHref} onValidate={r => { close(); setReview(r) }} actions={<>
          <ManualOperationalCloseButton dispatchId={row.dispatch_id} dispatchNumber={row.dispatch_number} status={dispatches.find(item => item.id === row.dispatch_id)?.status || row.state} thirdParty={isThirdParty(row.dispatch_id)} onClosed={() => { close(); void fetchDispatches() }} />
          <button type="button" onClick={() => setReview(row)} className="min-h-10 rounded-lg border border-slate-300 px-3 text-left text-sm font-semibold text-jrm-navy">Guía y conformidad</button>
          {canAddService && canAddRouteService({ status: row.state, plate: row.plate, scheduled_departure: row.scheduled_departure }) && <button type="button" onClick={() => setAddServiceId(row.dispatch_id)} className="min-h-10 rounded-lg border border-slate-300 px-3 text-left text-sm font-semibold text-jrm-navy">Agregar servicio a la ruta</button>}
          {canWrite('despacho') && row.modalidad === 'TERCERO' && <button type="button" onClick={() => setThirdId(row.dispatch_id)} className="min-h-10 rounded-lg border border-slate-300 px-3 text-left text-sm font-semibold text-violet-700">Compartir acceso GR · tercero</button>}
        </>} />
      }} renderManualClose={(row, closeDetail) => <ManualOperationalCloseButton dispatchId={row.dispatch_id} dispatchNumber={row.dispatch_number} status={dispatches.find(item => item.id === row.dispatch_id)?.status || row.state} thirdParty={isThirdParty(row.dispatch_id)} onClosed={() => { closeDetail(); setSelectedDispatch(null); void fetchDispatches() }} />} onShareRoutes={setShareRoutes} cancelableRoutes={dispatches.filter(d => d.status === 'PROGRAMADO').map(d => d.id)} onCancelRoute={canWrite('despacho') ? id => { const d = dispatches.find(x => x.id === id); if (d) setCancelTarget(d) } : undefined} rows={rows.filter(row => filteredDispatches.some(d => d.id === row.dispatch_id))} loading={loading} error={loadError} refreshedAt={refreshedAt} onRefresh={() => void fetchDispatches()} onEvidence={setReview} onDispatch={row => setSelectedDispatch(dispatches.find(d => d.id === row.dispatch_id) || null)} onAddService={canAddService ? row => setAddServiceId(row.dispatch_id) : undefined} onProvider={canWrite('despacho') ? row => setThirdId(row.dispatch_id) : undefined} />
      {routePanel?.what === 'economico' && <EconomicClosurePanel dispatchId={routePanel.id} initialTab="servicios" onClose={() => setRoutePanel(null)} onChanged={() => void fetchDispatches()} />}
      {routePanel?.what === 'documentos' && <Modal isOpen onClose={() => setRoutePanel(null)} title="Liquidación documentaria del viaje" maxWidth="max-w-6xl">
        <DispatchDocumentarySettlement dispatchId={routePanel.id} onChanged={() => void fetchDispatches()} /></Modal>}
      {cancelTarget && <SuspendDispatchDialog dispatch={cancelTarget} onClose={() => setCancelTarget(null)} onDone={async () => { setCancelTarget(null); setSelectedDispatch(null); await fetchDispatches() }} />}
      <AddRouteService dispatchId={addServiceId} onClose={() => setAddServiceId(null)} onChanged={() => { setSelectedDispatch(null); void fetchDispatches() }} />
      <DeliveryReview row={review} onClose={() => setReview(null)} onChanged={() => void fetchDispatches()} />
      <TerceroAvanceModal dispatchId={thirdId} onClose={() => setThirdId(null)} onChanged={() => void fetchDispatches()} />

      <Modal 
        isOpen={!!selectedDispatch} 
        onClose={() => setSelectedDispatch(null)} 
        title={`Expediente Operativo: ${selectedDispatch?.dispatch_number}`}
        maxWidth="max-w-7xl"
        footer={<div className="flex justify-end"><button type="button" onClick={() => setSelectedDispatch(null)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-jrm-navy">Cerrar expediente</button></div>}
      >
        {/* Abierto por enlace (?despacho=, p. ej. desde Costos por ruta o Documentos): el cierre del servicio va primero */}
        {selectedDispatch && <div className="mb-4"><ServiceClosure dispatchId={selectedDispatch.id} openEconomic={liquidate?.id === selectedDispatch.id && liquidate.what === 'economica'} openDocumentary={liquidate?.id === selectedDispatch.id && liquidate.what === 'documentaria'} onChanged={() => void fetchDispatches()} /></div>}
        {selectedDispatch && routeFile(selectedDispatch, () => setSelectedDispatch(null))}
      </Modal>
      <ConfirmarContenido requestId={contentId} onClose={() => setContentId(null)} onSaved={content.reload} />
    </div>
  )
}
