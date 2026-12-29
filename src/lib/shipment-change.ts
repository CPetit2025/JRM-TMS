import { isoLima } from './outsourcing-form'

// Cambio de la forma de envío: cómo salió de verdad un servicio cuyo transporte no se ejecutó.
// Mismas reglas que shipment_change (migración 20261231803000).

export type ShipmentKind = 'PERSONAL' | 'ENCOMIENDA' | 'UNIDAD_JRM' | 'NO_ENVIADO'
export const SHIPMENT_KIND: Record<ShipmentKind, { label: string; hint: string }> = {
  PERSONAL: { label: 'Personal JRM', hint: 'Un trabajador la llevó consigo' },
  ENCOMIENDA: { label: 'Encomienda', hint: 'Se envió por una agencia' },
  UNIDAD_JRM: { label: 'Unidad JRM', hint: 'La llevó una ruta nuestra' },
  NO_ENVIADO: { label: 'No se envió', hint: 'Se reprograma o se cancela' },
}

export type ShipmentForm = {
  kind: ShipmentKind | ''; reason: string; at: string
  name: string; document: string; phone: string; role: string; travel: string
  ruc: string; tracking: string; receiver: string
  cost: string; dispatchId: string; next: '' | 'REPROGRAMAR' | 'CANCELAR'; requiredAt: string
}
export const EMPTY_SHIPMENT: ShipmentForm = { kind: '', reason: '', at: '', name: '', document: '', phone: '', role: '', travel: '', ruc: '', tracking: '', receiver: '', cost: '', dispatchId: '', next: '', requiredAt: '' }

export const shipmentCost = (f: ShipmentForm) => f.cost.trim() === '' ? 0 : Number(f.cost.replace(',', '.'))

/** Lo primero que falta para guardar, o vacío si está completo. */
export function shipmentGap(f: ShipmentForm, hasFile: boolean, now = Date.now()): string {
  if (!f.kind) return 'Elija cómo se envió'
  return dataGap(f, hasFile, now) || (f.reason.trim().length < 10 ? 'Explique el motivo (mínimo 10 caracteres)' : '')
}
function dataGap(f: ShipmentForm, hasFile: boolean, now: number): string {
  if (f.kind === 'UNIDAD_JRM') return f.dispatchId ? '' : 'Elija la ruta que la llevó'
  if (f.kind === 'NO_ENVIADO') {
    if (!f.next) return 'Indique si se reprograma o se cancela'
    if (f.next === 'CANCELAR') return ''
    const next = Date.parse(isoLima(f.requiredAt))
    return !Number.isFinite(next) ? 'Indique la nueva fecha y hora' : next <= now ? 'La nueva fecha debe ser futura' : ''
  }
  const at = Date.parse(isoLima(f.at)), cost = shipmentCost(f)
  if (f.kind === 'PERSONAL') {
    if (f.name.trim().length < 5) return 'Indique el nombre completo de la persona'
    if (!/^[A-Za-z0-9]{8,12}$/.test(f.document.trim())) return 'Indique el DNI o carné (8 a 12 caracteres)'
    if (!/^\d{7,15}$/.test(f.phone.replace(/\D/g, ''))) return 'Indique un teléfono de contacto'
    if (f.role.trim().length < 3) return 'Indique el cargo o área'
  } else {
    if (f.name.trim().length < 3) return 'Indique la agencia'
    if (f.ruc.trim() && !/^\d{11}$/.test(f.ruc.trim())) return 'El RUC debe tener 11 dígitos'
    if (f.tracking.trim().length < 3) return 'Indique el número de guía de la agencia'
  }
  if (!Number.isFinite(at)) return 'Indique la fecha y hora de envío'
  if (at > now + 5 * 60000) return 'La fecha de envío no puede ser futura'
  if (!Number.isFinite(cost) || cost < 0 || Math.round(cost * 100) / 100 !== cost) return 'El costo debe tener máximo dos decimales'
  if (f.kind === 'ENCOMIENDA' && cost <= 0) return 'Indique el costo sin IGV'
  if ((f.kind === 'ENCOMIENDA' || cost > 0) && !hasFile) return 'Adjunte el comprobante'
  return ''
}

export function shipmentPayload(f: ShipmentForm, receipt: string | null) {
  const base = { kind: f.kind, reason: f.reason.trim() }
  if (f.kind === 'UNIDAD_JRM') return { ...base, dispatch_id: f.dispatchId }
  if (f.kind === 'NO_ENVIADO') return { ...base, details: { next: f.next, ...(f.next === 'REPROGRAMAR' ? { required_at: isoLima(f.requiredAt) } : {}) } }
  const details = f.kind === 'PERSONAL'
    ? { name: f.name.trim(), document: f.document.trim().toUpperCase(), phone: f.phone.trim(), role: f.role.trim(), travel: f.travel.trim() }
    : { name: f.name.trim(), ruc: f.ruc.trim(), tracking: f.tracking.trim(), receiver: f.receiver.trim() }
  return { ...base, shipped_at: isoLima(f.at), cost: shipmentCost(f), receipt, details }
}

type Unit = { plate?: string | null; modalidad?: string | null; driver_name?: string | null }
/** «Personal JRM» o «Encomienda» si el viaje salió sin unidad; vacío si es un viaje normal o un recojo del cliente. */
export function shipmentUnit(row: Unit): string {
  if (row.plate !== 'EXTERNO' || row.modalidad !== 'TERCERO') return ''
  return (['PERSONAL', 'ENCOMIENDA'] as const).map(k => SHIPMENT_KIND[k].label).find(l => row.driver_name?.startsWith(l)) || 'Sin unidad'
}
/** Persona o agencia, sin repetir la forma de envío. */
export const shipmentCarrier = (row: Unit) => { const unit = shipmentUnit(row); return unit ? (row.driver_name || '').replace(`${unit} · `, '') : row.driver_name || '' }

/** Correo para Compras: lo copia y envía Transporte desde Outlook, como el resto de tercerizaciones. */
export function shipmentMail(v: { st: number; request: string; ot: string | null; client: string | null; label: string; reason: string; providers: string | null; rescheduled?: boolean }) {
  const ot = v.ot ? `OT ${v.ot}` : v.request
  if (v.rescheduled) return {
    subject: `ST-${v.st} se reprograma · ${ot} · ${v.request}`,
    text: ['Estimados:', '', `La tercerización ST-${v.st} (${v.request}, ${ot}${v.client ? `, ${v.client}` : ''}) no salió en la fecha prevista y sigue vigente para la nueva fecha.`, '',
      v.label, `Motivo: ${v.reason}`, '', `Por favor, coordinar la nueva fecha${v.providers ? ` con ${v.providers} y confirmarnos si cobra la reprogramación` : ' en la cotización'}.`, '', 'Saludos.'].join('\n'),
  }
  return {
    subject: `ST-${v.st} no se ejecuta · ${ot} · ${v.request}`,
    text: ['Estimados:', '', `La tercerización ST-${v.st} (${v.request}, ${ot}${v.client ? `, ${v.client}` : ''}) no se ejecutará con un proveedor de transporte.`, '',
      `Forma de envío final: ${v.label}`, `Motivo: ${v.reason}`, '',
      v.providers ? `Por favor, avisar a ${v.providers} que el servicio queda sin efecto y confirmarnos si cobra la cancelación.` : 'Por favor, detener la cotización si aún está en curso.', '', 'Saludos.'].join('\n'),
  }
}
