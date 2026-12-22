'use client'

import { useMemo, useRef, useState } from 'react'
import { CheckCircle2, Loader2, PlayCircle } from 'lucide-react'
import { toast } from 'sonner'
import { usePermissions } from '@/hooks/usePermissions'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { dispatchClosureMessage, dispatchExecutionAction } from '@/lib/dispatch-execution'
import { AuditFindingReleaseBadge } from '@/components/despacho/AuditFindingReleaseBadge'
import { WmsDepartureNotice } from '@/components/despacho/WmsRelease'
import { falseFreightPayload, type FalseFreightValue } from '@/components/despacho/FalseFreight'
import { RouteCloseDialog, type RouteClosePreview } from '@/components/transport/RouteCloseDialog'

export function DispatchExecutionActions({ dispatch, onChanged }: {
  dispatch: { id: string; status: string; modalidad?: string | null }
  onChanged: () => void | Promise<void>
}) {
  const db = useMemo(() => createClient(), [])
  const { canWrite } = usePermissions()
  const [busy, setBusy] = useState(false)
  const [wmsBlocked, setWmsBlocked] = useState(false)
  const [preview, setPreview] = useState<RouteClosePreview | null>(null)
  const running = useRef(false)
  const action = dispatchExecutionAction(dispatch.status, dispatch.modalidad)
  if (!canWrite('despacho') || !action) return null

  const closeRoute = async (reason?: string) => {
    const result = await db.rpc('close_dispatch_route', { p_dispatch_id: dispatch.id, p_reason: reason ?? null })
    if (result.error) throw result.error
    const pending = Number(result.data?.pending_stops) || 0
    toast.success(dispatchClosureMessage(result.data || {}, dispatch.modalidad)
      + (pending > 0 ? ` · ${pending} parada(s) con sustento pendiente` : ''))
    setPreview(null)
    await onChanged()
  }
  const voidRoute = async (reason: string, falseFreight: FalseFreightValue | null) => {
    const result = await db.rpc('dispatch_suspend', { p_dispatch_id: dispatch.id, p_reason: reason, p_false_freight: falseFreight && falseFreightPayload(falseFreight) })
    if (result.error) throw result.error
    if (!result.data?.success) throw new Error(result.data?.error || 'No se pudo anular la ruta')
    toast.success('Ruta anulada por no ejecución: se liberó la reserva y las solicitudes volvieron a programación.' + (falseFreight ? ' El falso flete quedó por aprobar.' : ''))
    setPreview(null)
    await onChanged()
  }

  const execute = async () => {
    if (running.current || !canWrite('despacho')) return
    running.current = true
    setBusy(true)
    try {
      if (action.rpc === 'close_dispatch_route') {
        // Paradas sin conformidad o ruta sin salida: el diálogo explica y pide el motivo; si todo está completo, cierra directo.
        const { data, error } = await db.rpc('dispatch_route_close_preview', { p_dispatch_id: dispatch.id })
        if (error) throw error
        const p = data as RouteClosePreview
        if (!p?.success) throw new Error(p?.error || 'No se pudo revisar la ruta')
        if (p.pending > 0 || !p.can_close) setPreview({ ...p, dispatch_id: dispatch.id })
        else {
          await closeRoute()
          const rejected = p.stops.filter(s => s.false_freight).map(s => s.request_number)
          if (rejected.length) toast.info(`El cliente rechazó ${rejected.join(', ')}. Si hay un cobro por falso flete, regístrelo en Costos por ruta.`)
        }
        return
      }
      // The server owns Packing List/Nota, driver readiness and destination conformity gates.
      // A signed destination guide must never be required by this client before departure.
      const result = await db.rpc('transition_dispatch_status', {
        p_dispatch_id: dispatch.id, p_new_status: action.nextStatus, p_reason: action.reason,
      })
      if (result.error) throw result.error
      if (result.data?.success === false) throw new Error(result.data.error || 'No se pudo completar la operación')
      toast.success(action.nextStatus === 'RETORNO'
        ? 'Retorno autorizado.'
        : dispatch.modalidad === 'RECOJO_CLIENTE'
          ? 'Retiro preparado. El recojo por cliente no utiliza seguimiento GPS de transporte JRM.'
          : 'Salida preparada. El seguimiento GPS comenzará cuando el conductor inicie la operación desde la app.')
      await onChanged()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const departure = action.nextStatus === 'EN_CURSO'
  return <>{departure && <AuditFindingReleaseBadge dispatchId={dispatch.id} status={dispatch.status} />}
  {departure && <WmsDepartureNotice dispatchId={dispatch.id} onBlocked={setWmsBlocked} />}<button type="button" disabled={busy || (departure && wmsBlocked)}onClick={() => void execute()}
    className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-semibold text-white hover:bg-[#45413D] disabled:opacity-50">
    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : action.rpc === 'close_dispatch_route' ? <CheckCircle2 className="h-4 w-4" /> : <PlayCircle className="h-4 w-4" />}
    {action.label}
  </button>
  {preview && <RouteCloseDialog preview={preview} onClose={() => setPreview(null)}
    onConfirm={reason => closeRoute(reason)} onVoid={voidRoute} />}</>
}
