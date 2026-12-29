import type { OutsourcingService } from './outsourcing'
import type { ShipmentKind } from './shipment-change'

// Estado REAL de cada servicio tercerizado: cruza la gestión de Compras con la ruta que lo atendió.
// El punto de control es antes de la salida: proveedor y costo aprobados. Después solo se verifica (cierre económico).

export type QueueEntry = {
  id: string; number: number; request_id: string; request_number: string; contract_code: string | null; client: string | null
  service: OutsourcingService; quantity: number; assigned: number; remaining: number; suppliers: string | null; state: string; stage: number
  required_at: string | null; costs: { currency: string; amount: number; confirmed: boolean }[] | null
  specification?: Record<string, unknown>
}
export type ControlRoute = {
  request_id: string; reference_freight: number | null; dispatch_id: string | null; dispatch_number: string | number | null; status: string | null
  modalidad: string | null; carrier: string | null; tariff: boolean; plate: string | null; driver: string | null; freight: number | null
  scheduled_at: string | null; registered_at: string | null; departed_at?: string | null; stops: number
  resources: { service: string; provider: string | null; status: string; amount: number | null; unit?: string | null; final?: boolean }[]
  purchase?: RoutePurchase | null
  /** Cambio de la forma de envío: el transporte pedido no se ejecutó. */
  shipment?: { kind: ShipmentKind; label: string; reason: string; cost: number } | null
}
/** Confirmación de Compras registrada al programar la ruta, o la urgencia con su motivo. */
export type RoutePurchase = { confirmed_by_name: string | null; confirmed_at: string | null; evidence: string | null; note: string | null; exception_reason: string | null }
export type WithoutRequest = { dispatch_id: string; dispatch_number: string | number; carrier: string | null; plate: string | null; freight: number | null; scheduled_at: string | null; status: string; requests: string | null; purchase?: RoutePurchase | null }
export type ControlData = { since: string | null; routes: ControlRoute[]; without_request: WithoutRequest[] }

export const CONTROL = {
  BORRADOR: { label: 'Por enviar a Compras', tone: 'bg-slate-100 text-slate-700 ring-slate-200' },
  POR_COTIZAR: { label: 'Por cotizar', tone: 'bg-amber-50 text-amber-800 ring-amber-200' },
  VENCIDA: { label: 'Vencida sin proveedor', tone: 'bg-red-50 text-red-800 ring-red-200' },
  EN_COTIZACION: { label: 'Falta confirmar', tone: 'bg-sky-50 text-sky-800 ring-sky-200' },
  CONFIRMADA: { label: 'Proveedor confirmado', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  PROGRAMADA_SIN: { label: 'Programada sin cotización', tone: 'bg-orange-50 text-orange-800 ring-orange-200' },
  EJECUTADA_SIN: { label: 'Ejecutada sin cotización', tone: 'bg-red-50 text-red-800 ring-red-200' },
  EJECUTADA: { label: 'Ejecutada con confirmación', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  TARIFARIO: { label: 'Atendida con tarifario', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  PROPIA: { label: 'Atendida con flota propia', tone: 'bg-slate-100 text-slate-700 ring-slate-200' },
  NO_USADO: { label: 'No utilizado en la ruta', tone: 'bg-slate-100 text-slate-700 ring-slate-200' },
  AL_CIERRE: { label: 'Por hora, se liquida al cierre', tone: 'bg-sky-50 text-sky-800 ring-sky-200' },
  EN_RUTA: { label: 'Se registra en la ruta', tone: 'bg-slate-100 text-slate-700 ring-slate-200' },
  SIN_REGISTRO: { label: 'Sin registro en la ruta', tone: 'bg-amber-50 text-amber-800 ring-amber-200' },
  OTRO_MEDIO: { label: 'No ejecutada: otro envío', tone: 'bg-violet-50 text-violet-800 ring-violet-200' },
  OBSERVADA: { label: 'Observada por Compras', tone: 'bg-orange-50 text-orange-800 ring-orange-200' },
  CANCELADA: { label: 'Cancelada', tone: 'bg-slate-100 text-slate-500 ring-slate-200' },
} as const
export type ControlState = keyof typeof CONTROL

const EXECUTED = ['EN_CURSO', 'EN_RUTA', 'ENTREGADO', 'CIERRE_OPERATIVO', 'LIQUIDADO']
export type ControlRow = QueueEntry & { control: ControlState; route: ControlRoute | null; provider: string | null; amount: number | null; amountKind: string
  /** Salida del viaje ya ejecutado: la real o, si no se registró, la programada. */
  executedAt: string | null }

export function controlRow(entry: QueueEntry, route: ControlRoute | undefined, now = Date.now()): ControlRow {
  const r = route?.dispatch_id ? route : null
  const resource = entry.service === 'FLETE' ? null : route?.resources.find(x => x.service === entry.service && x.status !== 'ANULADO') || null
  const voided = entry.service !== 'FLETE' && !resource && !!route?.resources.some(x => x.service === entry.service)
  const pen = entry.costs?.find(c => c.currency === 'PEN')
  // Un recurso de apoyo (montacargas, grúa…) solo tiene precio de la ruta si alguien lo planificó; el estimado no es un pacto.
  const agreed = entry.service === 'FLETE' ? r?.modalidad === 'TERCERO' ? r.freight : null : resource?.amount ?? null
  // Compras confirma el gasto del transporte. Grúa, montacargas y demás apoyos se cobran por hora o jornada: se liquidan al cierre.
  const support = entry.service !== 'FLETE'
  const confirmed = !support && !!r?.purchase?.evidence || Number(entry.quantity) > 0 && Number(entry.remaining) <= 0 && ['CONFIRMADA', 'FINALIZADA'].includes(entry.state)
  const executed = !!r && EXECUTED.includes(String(r.status))
  // Otro medio de envío: el transporte pedido no se usó, y los apoyos solo cuentan si la ruta los registró
  const shipment = r?.shipment && r.shipment.kind !== 'NO_ENVIADO' ? r.shipment : null, unitless = !!shipment && shipment.kind !== 'UNIDAD_JRM'
  const control: ControlState = shipment && !support ? 'OTRO_MEDIO'
    : entry.state === 'CANCELADA' ? 'CANCELADA'
    : unitless && support && !resource ? 'NO_USADO'
    : r && confirmed ? executed ? 'EJECUTADA' : 'CONFIRMADA'
    : r && voided ? 'NO_USADO'
    : r && entry.service === 'FLETE' && r.modalidad !== 'TERCERO' ? 'PROPIA'
    : r && entry.service === 'FLETE' && r.tariff ? 'TARIFARIO'
    : r && entry.service !== 'FLETE' && !resource?.amount && !resource?.provider ? 'SIN_REGISTRO'
    : r && support ? 'AL_CIERRE'
    : r ? executed ? 'EJECUTADA_SIN' : 'PROGRAMADA_SIN'
    : entry.state === 'OBSERVADA' ? 'OBSERVADA'
    : confirmed ? 'CONFIRMADA'
    : support && !Number(entry.assigned) ? entry.stage === 0 ? 'BORRADOR' : 'EN_RUTA'
    : entry.required_at && Date.parse(entry.required_at) < now ? 'VENCIDA'
    : Number(entry.assigned) > 0 || entry.stage > 1 ? 'EN_COTIZACION'
    : entry.stage === 0 ? 'BORRADOR' : 'POR_COTIZAR'
  if (shipment && !support) return { ...entry, control, route: r, executedAt: executed ? r!.departed_at || r!.scheduled_at : null, provider: shipment.label,
    amount: unitless ? Number(shipment.cost) : null, amountKind: unitless ? 'Costo del envío' : '' }
  return {
    ...entry, control, route: r, executedAt: executed ? r!.departed_at || r!.scheduled_at : null,
    provider: entry.suppliers || (entry.service === 'FLETE' ? r?.modalidad === 'TERCERO' ? r.carrier : null : resource?.provider || null),
    amount: pen ? Number(pen.amount) : agreed === null || agreed === undefined ? null : Number(agreed),
    amountKind: pen ? pen.confirmed ? 'Confirmado por Compras' : 'Cotizado' : agreed === null || agreed === undefined ? '' : r?.tariff && !support ? 'Según tarifario' : support ? resource?.final ? 'Costo final' : resource?.unit === 'HORA' ? 'Por hora, estimado' : 'Estimado' : r?.purchase?.evidence ? 'Confirmado por Compras' : 'Pactado en la ruta',
  }
}

export type ControlGroup = 'GESTIONAR' | 'VENCIDA' | 'CONFIRMADA' | 'SIN' | ''
export const inGroup = (state: ControlState, group: ControlGroup) => group === '' ? true
  : group === 'GESTIONAR' ? ['BORRADOR', 'POR_COTIZAR', 'EN_COTIZACION', 'OBSERVADA'].includes(state)
  : group === 'VENCIDA' ? state === 'VENCIDA'
  : group === 'CONFIRMADA' ? ['CONFIRMADA', 'EJECUTADA', 'TARIFARIO'].includes(state)
  : ['EJECUTADA_SIN', 'PROGRAMADA_SIN'].includes(state)
