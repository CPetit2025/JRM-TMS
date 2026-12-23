'use client'

// «Cerrar ruta» con sustento pendiente (parche on-prem cierre-ruta-falso-flete.sql):
// - Todas las paradas entregadas o rechazadas: cierra directo, como siempre.
// - Paradas sin conformidad validada y la ruta salió: cierra con motivo; esas paradas quedan pendientes de sustento.
//   Si ninguna parada tiene sustento, solo el Jefe de Distribución cierra.
// - Sin evidencia de salida ni sustento: «Anular por no ejecución» libera la reserva y devuelve las solicitudes.
import { useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { FalseFreightQuestion, falseFreightError, type FalseFreightValue } from '@/components/despacho/FalseFreight'
import { Cut } from '@/components/ui/cut'

export type RouteClosePreview = {
  success: boolean; error?: string; dispatch_id: string; dispatch_number: string; status: string
  stops: { request_id: string; request_number: string; client: string | null; conformity: string; state: 'ENTREGADA' | 'RECHAZADA' | 'PENDIENTE'; rejection: string | null; false_freight: boolean }[]
  pending: number; backed: number; departed: boolean; can_close: boolean; needs_reason: boolean; needs_chief: boolean; is_chief: boolean
  can_void: boolean
}

const STATE_LABEL: Record<string, { label: string; cls: string }> = {
  ENTREGADA: { label: 'Entregada', cls: 'bg-emerald-100 text-emerald-800' },
  RECHAZADA: { label: 'Rechazada', cls: 'bg-slate-200 text-slate-700' },
  PENDIENTE: { label: 'Sin conformidad', cls: 'bg-amber-100 text-amber-800' },
}
const CONFORMITY_LABEL: Record<string, string> = { PENDIENTE: 'sin guía', RECIBIDA: 'guía recibida, por validar', OBSERVADA: 'guía observada', RECHAZADA: 'guía rechazada', VALIDADA: 'validada' }

export function RouteCloseDialog({ preview, onClose, onConfirm, onVoid }: {
  preview: RouteClosePreview
  onClose: () => void
  onConfirm: (reason: string) => Promise<void>
  onVoid: (reason: string, falseFreight: FalseFreightValue | null) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const [mode, setMode] = useState<'close' | 'void'>(preview.departed || !preview.can_void ? 'close' : 'void')
  const [charge, setCharge] = useState<FalseFreightValue | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  const trimmed = reason.trim()
  const blockedChief = mode === 'close' && preview.needs_chief && !preview.is_chief
  const blockedDeparture = mode === 'close' && !preview.departed && preview.pending > 0
  const valid = trimmed.length >= 10 && trimmed.length <= 500 && !blockedChief && !blockedDeparture
  const falseFreight = preview.stops.filter(s => s.false_freight)
  const close = () => { if (!running.current) onClose() }
  const submit = async () => {
    if (running.current || !valid) return
    const missing = mode === 'void' && charge ? falseFreightError(charge) : null
    if (missing) { setError(missing); return }
    running.current = true; setBusy(true); setError('')
    try { await (mode === 'void' ? onVoid(trimmed, charge) : onConfirm(trimmed)) } catch (failure) {
      setError((failure as { message?: string }).message || 'No se pudo completar la acción.')
    } finally { running.current = false; setBusy(false) }
  }

  return <Modal isOpen onClose={close} title={`${mode === 'void' ? 'Anular por no ejecución' : 'Cerrar ruta'} · ${preview.dispatch_number}`} maxWidth="max-w-2xl"
    footer={<div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={busy} onClick={close} className="min-h-11 rounded-lg border px-4 py-2 text-sm">Cancelar</button>
      <button type="button" disabled={busy || !valid} onClick={() => { void submit() }}
        className={`inline-flex min-h-11 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${mode === 'void' ? 'bg-red-700 hover:bg-red-800' : 'bg-[#1F1D1B] hover:bg-[#45413D]'}`}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}{mode === 'void' ? 'Anular y liberar la reserva' : 'Cerrar ruta con sustento pendiente'}
      </button></div>}>
    <div className="space-y-4 text-sm">
      {preview.can_void && <div role="radiogroup" aria-label="Acción" className="grid gap-2 sm:grid-cols-2">
        {([['close', 'La ruta sí salió', 'Registre la salida antes de cerrar; el cierre consume la reserva.'],
          ['void', 'La ruta no salió', 'Se anula: libera la reserva sin consumirla y las solicitudes vuelven a programación.']] as const).map(([k, title, text]) =>
          <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => { setMode(k); setError('') }}
            className={`rounded-lg border p-3 text-left ${mode === k ? 'border-[#1F1D1B] bg-slate-50 ring-1 ring-[#1F1D1B]' : 'border-slate-200 hover:bg-slate-50'}`}>
            <b className="block text-slate-800">{title}</b><span className="text-xs text-slate-600">{text}</span></button>)}
      </div>}

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="whitespace-nowrap w-full text-xs">
          <thead className="bg-slate-50 text-left text-slate-500"><tr><th className="px-2 py-1.5">Solicitud</th><th className="px-2 py-1.5">Cliente</th><th className="px-2 py-1.5">Parada</th><th className="px-2 py-1.5">Detalle</th><th className="px-2 py-1.5">Alerta</th></tr></thead>
          <tbody>{preview.stops.map(s => <tr key={s.request_id} className="border-t border-slate-100">
            <td className="px-2 py-1.5 font-semibold text-slate-800">{s.request_number}</td>
            <td className="px-2 py-1.5 text-slate-600"><Cut>{s.client || '—'}</Cut></td>
            <td className="px-2 py-1.5"><span className={`rounded px-1.5 py-0.5 font-semibold ${STATE_LABEL[s.state]?.cls}`}>{STATE_LABEL[s.state]?.label || s.state}</span></td>
            <td className="px-2 py-1.5 text-slate-500"><Cut>{(s.state === 'RECHAZADA' ? s.rejection : s.state === 'PENDIENTE' ? CONFORMITY_LABEL[s.conformity] || s.conformity : '') || '—'}</Cut></td>
            <td className="px-2 py-1.5">{s.false_freight ? <span className="rounded bg-orange-100 px-1.5 py-0.5 font-semibold text-orange-800">Posible falso flete</span> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>

      {mode === 'close' ? <>
        <p className="text-slate-700">Se cierra la ruta y se <b>consume toda su reserva</b> en la partida de la OT. {preview.pending > 0
          ? <>Las <b>{preview.pending}</b> parada(s) sin conformidad quedan <b>pendientes de sustento</b>: no se marcan como entregadas hasta que el Supervisor valide su guía, y el cierre final del servicio las seguirá exigiendo.</>
          : null}</p>
        {falseFreight.length > 0 && <p className="rounded-lg border border-orange-200 bg-orange-50 p-3 text-orange-900">El cliente rechazó {falseFreight.map(s => s.request_number).join(', ')}. El flete del servicio no cambia; si además hay un cobro por falso flete, regístrelo en Costos por ruta (lo aprueba Cierre económico).</p>}
        {blockedDeparture && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">La ruta no registra salida ni recorrido GPS. Registre la salida si el servicio se hizo{preview.can_void ? ', o elija «La ruta no salió»' : ''}.</p>}
        {blockedChief && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">Ninguna parada tiene conformidad validada: solo el Jefe de Distribución puede cerrar esta ruta.</p>}
      </> : <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-900">La ruta no registra salida, guías ni rechazos. Al anularla <b>se libera la reserva sin consumirla</b>, el flete programado se anula y las solicitudes vuelven a «aprobadas» para programarse de nuevo.</p>}

      <label className="block space-y-1 font-medium text-slate-800"><span>{mode === 'void' ? 'Motivo de la anulación *' : 'Motivo del cierre con sustento pendiente *'}</span>
        <textarea aria-label="Motivo" value={reason} onChange={e => setReason(e.target.value)} disabled={busy} maxLength={500} rows={3}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" placeholder={mode === 'void' ? 'Ej.: la unidad no salió por falta de carga.' : 'Ej.: el conductor enviará la guía firmada mañana.'} />
        <span className="block text-xs font-normal text-slate-500">De 10 a 500 caracteres. Queda en el historial de la ruta.</span></label>
      {mode === 'void' && <FalseFreightQuestion dispatchId={preview.dispatch_id} value={charge} onChange={setCharge} disabled={busy} />}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
    </div>
  </Modal>
}
