import { toast } from 'sonner'
import { askReason, type ReasonContent } from '@/components/ui/reason-dialog'
import { Cut } from '@/components/ui/cut'
import { createClient } from '@/lib/supabase/client'

type Falla = { id: string; description: string; severity: string; status: string; reported_at: string; work_order_id: string | null; preuse_operation_id: string | null; notes: string | null }
type Orden = { id: string; ot_code: string; status: string; order_type: string | null; description: string | null; downtime_start: string | null }

// Mismo criterio que release_unit_for_operation: crítica, o alta/media nacida del checklist pre-uso.
const nivel = (f: Falla) => f.severity.toUpperCase().replace('Í', 'I')
const bloquea = (f: Falla) => nivel(f) === 'CRITICA' || (!!f.preuse_operation_id && ['ALTA', 'MEDIA'].includes(nivel(f)))
const fecha = (value: string) => new Date(value).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
const DIAS = 30

async function detalle(plate: string): Promise<ReasonContent> {
  const supabase = createClient()
  const { data: unidad, error: errorUnidad } = await supabase.from('vehicles').select('id').eq('plate', plate).single()
  if (errorUnidad) throw errorUnidad
  const desde = new Date(Date.now() - DIAS * 86400000).toISOString()
  const campos = 'id, description, severity, status, reported_at, work_order_id, preuse_operation_id, notes'
  const [ordenes, abiertas, previas] = await Promise.all([
    supabase.from('maintenance_work_orders').select('id, ot_code, status, order_type, description, downtime_start').eq('vehicle_id', unidad.id).not('status', 'in', '(CERRADA,CANCELADA)'),
    supabase.from('maintenance_requests').select(campos).eq('vehicle_plate', plate).not('status', 'in', '(CERRADA,DESCARTADA)').order('reported_at', { ascending: false }),
    supabase.from('maintenance_requests').select(campos).eq('vehicle_plate', plate).eq('status', 'CERRADA').gte('reported_at', desde).ilike('notes', '%Liberada para operar por%'),
  ])
  if (ordenes.error || abiertas.error || previas.error) throw ordenes.error || abiertas.error || previas.error
  const ots = (ordenes.data || []) as Orden[], fallas = ((abiertas.data || []) as Falla[]).filter(bloquea)

  const iniciadas = ots.filter(o => ['EN_PROCESO', 'TERMINADA', 'VALIDACION'].includes(o.status) || o.downtime_start)
  const canceladas = ots.filter(o => !iniciadas.includes(o) && ['BORRADOR', 'APROBADA', 'PROGRAMADA', 'EN_ESPERA'].includes(o.status)
    && (o.order_type === 'EMERGENCIA' || fallas.some(f => f.work_order_id === o.id)))
  // Una falla convertida en OT solo se cierra si su OT se cancela aquí.
  const cerradas = fallas.filter(f => f.status !== 'CONVERTIDA_OT' || canceladas.some(o => o.id === f.work_order_id))
  const veces = (f: Falla) => ((previas.data || []) as Falla[]).filter(p => p.description === f.description).length
  const repetidas = cerradas.some(f => veces(f) > 0)

  if (iniciadas.length) return { blocked: `No se puede liberar todavía: tiene trabajo ya iniciado (${iniciadas.map(o => `${o.ot_code}, ${o.status.replaceAll('_', ' ').toLowerCase()}`).join('; ')}). Termínalo y ciérralo en el Gestor de OT.` }
  if (!cerradas.length && !canceladas.length) return { body: <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">No se encontraron fallas ni órdenes que la bloqueen. Al confirmar solo se actualiza el estado de la unidad.</p> }
  return { body: <div className="space-y-3">
    {cerradas.length > 0 && <section className="overflow-hidden rounded-lg border border-red-200">
      <h3 className="bg-red-50 px-3 py-2 text-sm font-semibold text-red-900">Fallas que se cerrarán ({cerradas.length})</h3>
      <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto">{cerradas.map(f => <li key={f.id} className="flex items-center gap-3 px-3 py-2 text-sm">
        <span className="shrink-0 text-xs font-semibold text-red-700">{nivel(f) === 'CRITICA' ? 'Crítica' : nivel(f) === 'ALTA' ? 'Alta' : 'Media'}</span>
        <Cut max="max-w-none" className="min-w-0 flex-1 text-slate-800" title={f.description}>{f.description.replace(/^Fallo crítico en inspección: /, '')}</Cut>
        {veces(f) > 0 && <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">Se repite</span>}
        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-slate-500">{fecha(f.reported_at)}</span>
      </li>)}</ul>
    </section>}
    {canceladas.length > 0 && <section className="overflow-hidden rounded-lg border border-slate-200">
      <h3 className="bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">Órdenes sin iniciar que se cancelarán ({canceladas.length})</h3>
      <ul className="max-h-36 divide-y divide-slate-100 overflow-y-auto">{canceladas.map(o => <li key={o.id} className="flex items-center gap-3 px-3 py-2 text-sm">
        <span className="shrink-0 whitespace-nowrap font-medium text-slate-900">{o.ot_code}</span><Cut max="max-w-none" className="min-w-0 flex-1 text-slate-600">{o.description || '—'}</Cut>
      </li>)}</ul>
    </section>}
    {repetidas && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">«Se repite»: la misma falla ya se cerró al liberar esta unidad en los últimos {DIAS} días. Confirma que esta vez quedó reparada.</p>}
  </div> }
}

/** Liberación operativa (release_unit_for_operation): cancela OT sin iniciar y cierra las fallas que bloquean la unidad.
 *  Devuelve true si se liberó; avisa los motivos que aún impiden programarla. */
export async function releaseUnitForOperation(plate: string): Promise<boolean> {
  const reason = await askReason({
    title: `Liberar ${plate} para operar`,
    description: 'La unidad volverá a estar disponible para programar rutas.',
    load: () => detalle(plate),
    options: ['Falla reparada', 'Revisada, sin falla', 'Reporte duplicado o por error', 'Otro'],
    label: 'Qué se hizo y quién lo revisó',
    placeholder: 'Ej.: se cambiaron los faros delanteros, probado por el mecánico',
    minLength: 10,
    confirmLabel: 'Liberar unidad',
    onConfirm: async text => {
      const { data, error } = await createClient().rpc('release_unit_for_operation', { p_plate: plate, p_reason: text })
      if (error || !data?.success) return error?.message || data?.error || 'No se pudo liberar la unidad'
      if (data.eligibility?.status === 'NO_APTO') toast.warning(data.message, { duration: 10000 })
      else toast.success(data.message)
      return null
    },
  })
  return reason !== null
}
