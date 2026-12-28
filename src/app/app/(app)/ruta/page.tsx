"use client"
import { dispatchStatusLabel } from '@/lib/dispatch-status'
import { useState, useEffect, useMemo } from 'react'
import { MapPin, CheckCircle2, Navigation2, Loader2, Navigation, AlertCircle, Clock, FileText } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { useRouter } from 'next/navigation'
import { nativeRouteTracker } from '@/lib/native-route-tracker'
import { readRouteQueue, routeQueueKey, syncRoutePoints, saveOfflineAction, syncOfflineActions } from '@/lib/route-point-sync'
import { useActiveTrip, type ActiveTrip, type ActiveTripContextValue, type TripStop } from '@/contexts/ActiveTripContext'
import { DriverDelivery } from '@/components/delivery/DriverDelivery'
import { RouteIncidents } from '@/components/delivery/RouteIncidents'
import { TripOdometer } from '@/components/delivery/TripOdometer'
import { TripDocuments } from '@/components/evidence/TripDocuments'
import { WmsDepartureNotice } from '@/components/despacho/WmsRelease'

type RouteStop = TripStop & { transport_requests: Pick<TripStop, 'request_number' | 'request_type' | 'pickup_address' | 'delivery_address'> }
const ignoreReady = () => {}  // con el viaje cerrado la lectura de llegada no bloquea nada
type RouteDispatch = ActiveTrip & { contract_id?: string; dispatch_requests: RouteStop[]; start_lat?: number; start_lon?: number; return_actual_km?: number | null }
const message = (err: unknown) => err && typeof err === 'object' && 'message' in err ? String(err.message) : 'Error de conexión'

export default function RutaActivaPage() {
  const router = useRouter()
  const [driver, setDriver] = useState<ActiveTripContextValue['driver']>(null)
  const [dispatch, setDispatch] = useState<RouteDispatch | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeStep, setActiveStep] = useState(0)
  const [processing, setProcessing] = useState(false)
  const [wmsBlocked, setWmsBlocked] = useState(false)
  const [startOdoReady, setStartOdoReady] = useState(false), [endOdoReady, setEndOdoReady] = useState(false)

  const supabase = useMemo(() => createClient(), [])
  const { driver: contextDriver, user, trip, loading: contextLoading, refresh } = useActiveTrip()

  useEffect(() => {
    if (contextLoading) return
    if (!contextDriver) { router.replace('/app'); return }
    const timer = window.setTimeout(() => {
      setDriver(contextDriver)
      const requests = (trip?.stops || []).map(stop => ({ ...stop,
        transport_requests: { request_number: stop.request_number, request_type: stop.request_type,
          pickup_address: stop.pickup_address, delivery_address: stop.delivery_address } }))
      const firstPending = requests.findIndex(stop => stop.conformity ? !['VALIDADA', 'NO_APLICA', 'RECHAZO_DESTINO'].includes(stop.conformity) : stop.status !== 'ENTREGADO')
      setActiveStep(firstPending >= 0 ? firstPending : requests.length)
      setDispatch(trip ? { ...trip, contract_id: trip.contract?.id, dispatch_requests: requests } : null)
      setLoading(false)
      void syncRoutePoints().catch(() => {})
      void syncOfflineActions().catch(() => {})
    }, 0)
    return () => window.clearTimeout(timer)
  }, [contextDriver, contextLoading, router, trip])

  // Cierre operativo (último punto o 00:00): la ruta ya no registra GPS
  const closedStatus = dispatch?.status
  useEffect(() => {
    if (closedStatus === 'RETORNO_COMPLETADO' && nativeRouteTracker) void nativeRouteTracker.stop().catch(() => {})
  }, [closedStatus])

  const handleIniciarRuta = async () => {
    if (!dispatch || !driver) return
    setProcessing(true)
    const loadingToast = toast.loading('Obteniendo ubicación e iniciando ruta...')

    try {
      let startLat = null
      let startLon = null
      let startPosition: GeolocationPosition | null = null

      try {
        if (navigator.geolocation) {
          const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000 })
          })
          startLat = pos.coords.latitude
          startLon = pos.coords.longitude
          startPosition = pos
        }
      } catch { /* El odómetro del checklist permite comenzar y medir por parada si no hay GPS. */ }

      const { error } = await supabase.rpc('start_dispatch_route', {
        p_dispatch_id: dispatch.id, p_lat: startLat, p_lon: startLon
      })

      if (error) throw error
      if (startPosition && startPosition.coords.accuracy <= 30) {
        const { error: firstPointError } = await supabase.from('route_track_points').insert({
          id: crypto.randomUUID(), dispatch_id: dispatch.id, driver_id: driver.id,
          recorded_at: new Date(startPosition.timestamp).toISOString(),
          latitude: startPosition.coords.latitude, longitude: startPosition.coords.longitude,
          accuracy_m: startPosition.coords.accuracy,
          speed_mps: startPosition.coords.speed
        })
        if (firstPointError) toast.warning('Punto GPS inicial pendiente. Revisa la conexión.')
      }

      toast.success(startPosition ? 'Ruta iniciada con éxito. Conduzca con cuidado.' : 'Ruta iniciada con odómetro. Registre lectura y foto en cada parada.', { id: loadingToast })
      if (nativeRouteTracker) {
        try { await nativeRouteTracker.start({ dispatchId: dispatch.id, driverId: driver.id }) }
        catch { toast.warning('Seguimiento nativo no disponible; mantén abierta la app para registrar GPS.') }
      }
      setDispatch({ ...dispatch, status: 'EN RUTA', start_lat: startLat ?? undefined, start_lon: startLon ?? undefined })
      await refresh()
    } catch (err) {
      toast.error('Error al iniciar: ' + message(err), { id: loadingToast })
    } finally {
      setProcessing(false)
    }
  }

  const handleRequestReturn = async () => {
    if (!dispatch || !driver) return
    setProcessing(true)
    try {
      if (nativeRouteTracker) {
        await nativeRouteTracker.stop()
      }
      try {
        const pendingCount = await syncRoutePoints()
        if (pendingCount > 0) {
          toast('Hay puntos pendientes de envío.', { icon: '⚠️' })
        }
      } catch {
        toast('Modo Offline: Sincronización pendiente.', { icon: '⚠️' })
      }
      const { error } = await supabase.rpc('request_dispatch_return', { p_dispatch_id: dispatch.id })
      if (error) throw error
      toast.success('Solicitud enviada al Supervisor.')
      setDispatch({ ...dispatch, status: 'ESPERANDO_AUTORIZACION' })
      await refresh()
    } catch (err) {
      if (!navigator.onLine || message(err).includes('fetch')) {
         toast.warning('Modo Offline: Solicitud de retorno guardada localmente.', { icon: '⚠️' })
         saveOfflineAction('request_dispatch_return', { p_dispatch_id: dispatch.id })
         setDispatch({ ...dispatch, status: 'ESPERANDO_AUTORIZACION' })
      } else {
         if (nativeRouteTracker) {
           void nativeRouteTracker.start({ dispatchId: dispatch.id, driverId: driver.id })
         }
         toast.error('Error al solicitar retorno: ' + message(err))
      }
    } finally {
      setProcessing(false)
    }
  }

  const handleCompleteReturn = async () => {
    if (!dispatch || !driver) return
    setProcessing(true)
    try {
      if (nativeRouteTracker) await nativeRouteTracker.stop()
      const position = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject,
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }))
      if (position.coords.accuracy > 30) throw new Error('Espera una señal GPS de 30 m o mejor')
      const pendingPoints = readRouteQueue()
      pendingPoints.push({
        id: crypto.randomUUID(), dispatch_id: dispatch.id, driver_id: driver.id,
        recorded_at: new Date(position.timestamp).toISOString(),
        latitude: position.coords.latitude, longitude: position.coords.longitude,
        accuracy_m: position.coords.accuracy, speed_mps: position.coords.speed
      })
      localStorage.setItem(routeQueueKey, JSON.stringify(pendingPoints))
      try {
        const pendingCount = await syncRoutePoints()
        if (pendingCount > 0) {
          toast.warning(`Hay ${pendingCount} puntos GPS locales pendientes de envío.`)
        }
      } catch (syncErr) {
        console.warn('Error sincronizando GPS en retorno, se enviará luego:', syncErr)
        toast.warning('Modo Offline: GPS guardado localmente.')
      }
      const { data, error } = await supabase.rpc('complete_dispatch_return', { p_dispatch_id: dispatch.id })
      if (error) throw error
      toast.success(`Retorno registrado: ${Number(data.return_actual_km).toFixed(3)} km GPS`)
      setDispatch({ ...dispatch, status: 'RETORNO_COMPLETADO',
        return_actual_km: data.return_actual_km, actual_distance_km: data.actual_distance_km })
      await refresh()
    } catch (err) {
      if (!navigator.onLine || message(err).includes('fetch')) {
         toast.warning('Modo Offline: Llegada a base guardada localmente.', { icon: '⚠️' })
         saveOfflineAction('complete_dispatch_return', { p_dispatch_id: dispatch.id })
         setDispatch({ ...dispatch, status: 'RETORNO_COMPLETADO' })
      } else {
         if (nativeRouteTracker) void nativeRouteTracker.start({ dispatchId: dispatch.id, driverId: driver.id })
         toast.error('Error al confirmar llegada: ' + message(err))
      }
    } finally {
      setProcessing(false)
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh]">
        <Loader2 className="w-8 h-8 animate-spin text-[#1F1D1B]" />
        <p className="mt-4 text-slate-500 font-medium">Cargando ruta...</p>
      </div>
    )
  }

  if (!dispatch || !dispatch.dispatch_requests || dispatch.dispatch_requests.length === 0) {
    return (
      <div className="p-4 max-w-md mx-auto pb-24 relative">
        <h1 className="px-2 text-xl font-black text-[#1F1D1B]">Viajes</h1>

        <div className="flex flex-col items-center justify-center min-h-[40vh] p-6 text-center mt-10">
          <div className="w-20 h-20 bg-slate-100 rounded-full flex items-center justify-center mb-4">
            <AlertCircle className="w-10 h-10 text-slate-400" />
          </div>
          <h2 className="text-xl font-bold text-slate-800 mb-2">No hay rutas activas</h2>
          <p className="text-slate-500 mb-6 max-w-xs mx-auto">
            No tienes ningún despacho programado ni en curso en este momento.
          </p>

          <button
            onClick={() => { setLoading(true); void refresh().finally(() => setLoading(false)) }}
            className="bg-[#1F1D1B] text-white px-6 py-3 rounded-xl font-bold hover:bg-[#45413D] transition-colors shadow-md"
          >
            Actualizar
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 max-w-md mx-auto pb-24 relative">
      <div className="mb-4 px-2">
        <div>
          <h1 className="text-xl font-black text-[#1F1D1B] tracking-tight">Ruta Activa</h1>
          <p className="text-xs text-slate-500 font-medium mt-1">
            Placa Asignada: <span className="font-bold text-[#1F1D1B]">{dispatch?.vehicle_plate || 'Sin asignar'}</span>
          </p>
        </div>
      </div>

      {/* Header Info */}
      <div className="bg-[#1F1D1B] text-white p-4 rounded-xl shadow-lg mb-6 flex justify-between items-center">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold">{dispatch.dispatch_number}</h2>
          </div>
          <p className="text-blue-200 text-sm mt-1">{dispatch.dispatch_requests?.length || 0} Paradas asignadas</p>
        </div>
        <div className={`border px-3 py-1 rounded-full text-[10px] font-bold tracking-wide text-center
          ${dispatch.status === 'PROGRAMADO' ? 'bg-amber-500/20 text-amber-300 border-amber-400' :
            dispatch.status === 'EN RUTA' ? 'bg-green-500/20 text-green-300 border-green-400' :
            dispatch.status === 'ESPERANDO_AUTORIZACION' ? 'bg-orange-500/20 text-orange-300 border-orange-400' :
            'bg-blue-500/20 text-blue-300 border-blue-400'
          }`}
        >
          {dispatchStatusLabel(dispatch.status)}
        </div>
      </div>

      <TripDocuments dispatchId={dispatch.id} requestNumbers={Object.fromEntries((dispatch.dispatch_requests || [])
        .map((r: { transport_request_id: string; transport_requests?: { request_number?: string | null } }) => [r.transport_request_id, r.transport_requests?.request_number || '']))} />

      {dispatch.status === 'PROGRAMADO' ? (
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm text-center">
          <div className="w-16 h-16 bg-blue-100 text-[#1F1D1B] rounded-full flex items-center justify-center mx-auto mb-4">
            <Navigation className="w-8 h-8" />
          </div>
          <h3 className="text-lg font-bold text-slate-800 mb-2">Ruta Programada</h3>
          <p className="text-slate-500 text-sm mb-6">Usted tiene {dispatch.dispatch_requests?.length || 0} paradas asignadas. Presione el botón para iniciar la ruta y permitir el registro de las entregas.</p>
          <div className="mb-4 empty:hidden"><WmsDepartureNotice dispatchId={dispatch.id} onBlocked={setWmsBlocked} /></div>
          {user && <div className="mb-4"><TripOdometer dispatchId={dispatch.id} userId={user.id} kind="SALIDA" plate={dispatch.vehicle_plate} onReady={setStartOdoReady} /></div>}
          <button
            onClick={handleIniciarRuta}
            disabled={processing || wmsBlocked || !startOdoReady}
            className="w-full bg-[#1F1D1B] text-white py-3 rounded-xl font-bold shadow hover:bg-[#45413D] flex justify-center items-center gap-2 disabled:opacity-70"
          >
            {processing ? <Loader2 className="w-5 h-5 animate-spin" /> : "INICIAR RUTA"}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {dispatch.dispatch_requests?.map((req, index) => {
            const isActive = index === activeStep && ['EN RUTA', 'EN_CURSO'].includes(dispatch.status)
            const isPast = index < activeStep
            const ot = req.transport_requests
            const typeLabel = ot?.request_type || (ot?.pickup_address?.includes('Lurin') ? 'RECOJO' : 'ENTREGA')

            return (
              <div key={req.transport_request_id} className={`relative flex gap-4 ${isPast ? 'opacity-60' : ''}`}>

                {/* Línea de conexión */}
                {index < dispatch.dispatch_requests.length - 1 && (
                  <div className={`absolute left-[19px] top-[40px] bottom-[-20px] w-0.5 ${isPast ? 'bg-[#1F1D1B]' : 'bg-slate-200'}`} />
                )}

                {/* Icono de estado */}
                <div className="mt-1 z-10">
                  {isPast && req.conformity === 'RECHAZO_DESTINO' ? (
                    <div className="w-10 h-10 rounded-full bg-red-600 flex items-center justify-center" title="Rechazada en destino">
                      <AlertCircle className="w-6 h-6 text-white" />
                    </div>
                  ) : isPast ? (
                    <div className="w-10 h-10 rounded-full bg-[#1F1D1B] flex items-center justify-center">
                      <CheckCircle2 className="w-6 h-6 text-white" />
                    </div>
                  ) : isActive ? (
                    <div className="w-10 h-10 rounded-full bg-blue-100 border-2 border-blue-500 flex items-center justify-center shadow-[0_0_15px_rgba(59,130,246,0.5)]">
                      <Navigation2 className="w-5 h-5 text-blue-600" />
                    </div>
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-white border-2 border-slate-300 flex items-center justify-center">
                      <MapPin className="w-5 h-5 text-slate-400" />
                    </div>
                  )}
                </div>

                {/* Contenido de la parada */}
                <div className={`flex-1 bg-white p-4 rounded-xl border shadow-sm ${isActive ? 'border-blue-300 ring-2 ring-blue-50' : 'border-slate-200'}`}>
                  <div className="flex justify-between items-start mb-2">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${typeLabel === 'RECOJO' ? 'bg-orange-100 text-orange-700' : 'bg-purple-100 text-purple-700'}`}>
                      {typeLabel}
                    </span>
                    {isPast && req.conformity === 'RECHAZO_DESTINO' ? <span className="text-xs font-bold text-red-700">Rechazada en destino</span>
                      : isPast && <span className="text-xs font-bold text-green-600">{Number(req.leg_actual_km || 0).toFixed(3)} km GPS{req.leg_gps_complete === false ? ' · parcial' : ''}</span>}
                  </div>

                  {req.document_number && (
                    <div className="inline-block bg-blue-50 text-blue-800 text-[10px] font-bold px-2 py-1 rounded border border-blue-200 mb-2">
                      {req.document_type === 'GR' ? 'GR' : 'NS'}: {req.document_number}
                    </div>
                  )}

                  <p className={`text-lg font-black leading-tight ${isActive ? 'text-blue-900' : 'text-[#1F1D1B]'}`}>{req.ot_code ? `OT ${req.ot_code}` : req.reference || 'Sin OT'}</p>
                  {req.content && req.content !== req.ot_code && <p className={`mt-0.5 text-sm font-semibold ${req.content === 'Contenido por confirmar' ? 'text-amber-700' : 'text-slate-800'}`}>{req.content === 'Contenido por confirmar' ? req.content : `Lleva: ${req.content}`}</p>}
                  <p className="mt-0.5 text-sm font-semibold text-slate-800">{req.party_name || `${req.party_label || 'Cliente'} sin registrar`}<span className="ml-1 text-xs font-normal text-slate-500">· {req.party_label || 'Cliente'}</span></p>
                  <h3 className={`mt-1 text-xs font-semibold ${isActive ? 'text-blue-800' : 'text-slate-500'}`}>Solicitud {ot.request_number}</h3>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">{ot.delivery_address || ot.pickup_address}</p>

                  {(['CIERRE_OPERATIVO','RETORNO_COMPLETADO'].includes(dispatch.status) || isActive || (isPast && ['EN RUTA','EN_CURSO','ESPERANDO_AUTORIZACION','RETORNO','RETORNO_COMPLETADO','ENTREGADO','CIERRE_OPERATIVO'].includes(dispatch.status))) && user && driver && <div className="mt-4 border-t pt-4"><DriverDelivery dispatchId={dispatch.id} requestId={req.transport_request_id} driverId={driver.id} userId={user.id} guide={req.document_number || ''} documentaryOnly={['CIERRE_OPERATIVO','RETORNO_COMPLETADO'].includes(dispatch.status)} requireOdometer={dispatch.modalidad !== 'TERCERO' && dispatch.vehicle_plate !== 'EXTERNO' && (!['CIERRE_OPERATIVO','RETORNO_COMPLETADO'].includes(dispatch.status) || req.stop_odometer == null)} onChanged={refresh} /></div>}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {['EN RUTA', 'EN_CURSO', 'ESPERANDO_AUTORIZACION', 'RETORNO'].includes(dispatch.status) && <a href="/app/gastos" className="mt-6 flex min-h-11 items-center justify-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-4 font-semibold text-violet-900">
        <FileText className="h-4 w-4" aria-hidden />Registrar gasto del viaje (combustible, peaje, viático)</a>}
      {['EN RUTA', 'EN_CURSO', 'ESPERANDO_AUTORIZACION', 'RETORNO'].includes(dispatch.status) && <div className="mt-6"><RouteIncidents dispatchId={dispatch.id}
        stops={(dispatch.dispatch_requests || []).map(r => ({ id: r.transport_request_id, label: `${r.ot_code ? `OT ${r.ot_code}` : r.transport_requests?.request_number || 'Parada'} · ${r.party_name || ''}` }))} /></div>}

      {/* Fin de ruta - Esperando Autorización */}
      {dispatch.status === 'EN RUTA' && activeStep >= (dispatch.dispatch_requests?.length || 0) && (
        <div className="mt-8 bg-green-50 border border-green-200 p-6 rounded-xl text-center">
          <div className="w-16 h-16 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle2 className="w-10 h-10" />
          </div>
          <h2 className="text-xl font-bold text-green-900 mb-2">¡Ruta Culminada!</h2>
          <p className="text-sm text-green-700 mb-6">Todos los puntos de su hoja de ruta han sido marcados exitosamente. Solicite al supervisor instrucciones o autorización de retorno.</p>
          <button
            onClick={handleRequestReturn}
            disabled={processing}
            className="w-full bg-[#1F1D1B] text-white px-6 py-3 rounded-xl font-bold shadow hover:bg-[#45413D] flex items-center justify-center gap-2"
          >
            {processing ? <Loader2 className="w-5 h-5 animate-spin" /> : "Solicitar Retorno a Supervisor"}
          </button>
        </div>
      )}

      {/* Estado: Esperando Autorización */}
      {dispatch.status === 'ESPERANDO_AUTORIZACION' && (
        <div className="mt-8 bg-orange-50 border border-orange-200 p-6 rounded-xl text-center">
          <div className="w-16 h-16 bg-orange-100 text-orange-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <Clock className="w-10 h-10 animate-pulse" />
          </div>
          <h2 className="text-xl font-bold text-orange-900 mb-2">Esperando Autorización</h2>
          <p className="text-sm text-orange-700 mb-6">Se ha notificado al Supervisor de Transporte que su ruta culminó. Manténgase a la espera por nuevas paradas o confirmación de retorno.</p>
          <button
            onClick={() => void refresh()}
            className="w-full bg-white text-orange-700 border border-orange-300 px-6 py-2 rounded-xl font-bold shadow-sm"
          >
            Actualizar Pantalla
          </button>
        </div>
      )}

      {/* Estado: Retorno */}
      {dispatch.status === 'RETORNO' && (
        <div className="mt-8 bg-blue-50 border border-blue-200 p-6 rounded-xl text-center">
          <div className="w-16 h-16 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <Navigation2 className="w-10 h-10 transform -rotate-45" />
          </div>
          <h2 className="text-xl font-bold text-blue-900 mb-2">Retorno Autorizado</h2>
          <p className="text-sm text-blue-700 mb-6">Puede retornar a Base. Conduzca con cuidado.</p>
          {user && <div className="mb-3"><TripOdometer dispatchId={dispatch.id} userId={user.id} kind="LLEGADA" onReady={setEndOdoReady} /></div>}
          <button onClick={handleCompleteReturn} disabled={processing || !endOdoReady}
            className="w-full mb-3 bg-[#1F1D1B] text-white px-6 py-3 rounded-xl font-bold disabled:opacity-50">
            {processing ? 'Sincronizando GPS...' : 'Confirmar llegada a base'}
          </button>
          <a href="/app/liquidacion" className="inline-flex items-center gap-2 bg-blue-600 text-white px-6 py-3 rounded-xl font-bold shadow hover:bg-blue-700">
            <FileText className="w-5 h-5" />
            Ir a Liquidar Gastos
          </a>
        </div>
      )}

      {dispatch.status === 'CIERRE_OPERATIVO' && user && <div className="mb-3"><TripOdometer dispatchId={dispatch.id} userId={user.id} kind="LLEGADA" onReady={ignoreReady} /></div>}
      {dispatch.status === 'CIERRE_OPERATIVO' && <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><strong>Cierre operativo a las 00:00 de Lima</strong><p className="mt-1">Unidad y conductor liberados. Las guías pendientes se cargan en los servicios de esta ruta y siguen sujetas a validación del Supervisor de Transporte. Este corte no confirma entrega ni retorno.</p></div>}

      {dispatch.status === 'RETORNO_COMPLETADO' && (() => {
        const pendingGuides = (dispatch.dispatch_requests || []).filter(stop => !['RECIBIDA', 'VALIDADA', 'NO_APLICA', 'RECHAZO_DESTINO'].includes(stop.conformity || '')).length
        return <div className="mt-8 bg-green-50 border border-green-200 p-6 rounded-xl text-center">
          <CheckCircle2 className="w-12 h-12 mx-auto mb-3 text-green-600" />
          <h2 className="text-xl font-bold text-green-900">Ruta cerrada · unidad liberada</h2>
          {dispatch.return_actual_km ? <p className="text-sm text-green-700 mt-2">Retorno: {Number(dispatch.return_actual_km).toFixed(3)} km · Total: {Number(dispatch.actual_distance_km || 0).toFixed(3)} km GPS.</p> : null}
          <p className={`text-sm mt-2 ${pendingGuides ? 'font-semibold text-amber-800' : 'text-green-700'}`}>{pendingGuides ? `Falta subir ${pendingGuides === 1 ? 'la guía de 1 punto' : `las guías de ${pendingGuides} puntos`}: adjúntalas en cada punto de arriba.` : 'Solo queda la liquidación documentaria en oficina.'}</p>
        </div>
      })()}

    </div>
  )
}
