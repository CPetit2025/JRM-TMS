'use client'

// Falso flete: costo ADICIONAL del servicio (no rebaja el flete). Aplica a un servicio ya ejecutado o a uno planificado que
// se suspendió. Nunca se aplica solo: se registra con importe, causa y motivo, y siempre lo aprueba Cierre económico
// (parche on-prem zz-falso-flete-adicional.sql). Lo comparten Costos por ruta, «Cancelar despacho» y «Anular por no ejecución».
import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { errorMessage, money } from '@/lib/caja'

export const FALSE_FREIGHT_CAUSES: [string, string][] = [
  ['CLIENTE_NO_RECIBE', 'El cliente no recibió'], ['CLIENTE_SUSPENDE', 'El cliente suspendió o reprogramó'],
  ['SEGUNDA_VISITA', 'Segunda visita o viaje adicional'], ['CARGA_NO_LISTA', 'Carga no lista (almacén o producción)'],
  ['DOCUMENTOS', 'Falta o error en documentos'], ['SUSPENSION_JRM', 'Suspensión interna de JRM'], ['OTRO', 'Otra causa'],
]
export type FalseFreightValue = { request: string; amount: string; cause: string; reason: string; document: string }
export const EMPTY_FALSE_FREIGHT: FalseFreightValue = { request: '', amount: '', cause: '', reason: '', document: '' }
type Context = { freight: number; requests: { id: string; request_number: string; client: string | null; charge_to: string | null }[] }

/** Lo que falta para registrar, o null si está completo (las mismas reglas que valida la base) */
export function falseFreightError(v: FalseFreightValue) {
  if (!v.request) return 'Elija la solicitud que genera el falso flete'
  if (!/^\d+([.,]\d{1,2})?$/.test(v.amount.trim()) || !(Number(v.amount.replace(',', '.')) > 0)) return 'Indique el importe del falso flete (mayor a 0, hasta dos decimales)'
  if (!v.cause) return 'Elija la causa del falso flete'
  if (v.reason.trim().length < 10) return 'Explique el motivo del falso flete (mínimo 10 caracteres)'
  return null
}
export const falseFreightPayload = (v: FalseFreightValue) => ({
  request_id: v.request, amount: Number(v.amount.replace(',', '.')), cause: v.cause, reason: v.reason.trim(), document: v.document.trim() || null,
})

const field = 'mt-1 block min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm font-normal'

export function FalseFreightFields({ dispatchId, value, onChange, disabled }: {
  dispatchId: string; value: FalseFreightValue; onChange: (v: FalseFreightValue) => void; disabled?: boolean
}) {
  const db = useMemo(() => createClient(), [])
  const [context, setContext] = useState<Context | null>(null)
  const [error, setError] = useState('')
  const latest = useRef({ value, onChange })
  useEffect(() => { latest.current = { value, onChange } })
  useEffect(() => {
    let alive = true
    void db.rpc('false_freight_context', { p_dispatch_id: dispatchId }).then(({ data, error: e }) => {
      if (!alive) return
      if (e || !data) { setError(e ? errorMessage(e) : 'Sin permiso para registrar un falso flete'); return }
      const c = data as Context
      setContext(c)
      // Una sola solicitud: no hace falta elegirla
      if (c.requests.length === 1 && !latest.current.value.request) latest.current.onChange({ ...latest.current.value, request: c.requests[0].id })
    })
    return () => { alive = false }
  }, [db, dispatchId])
  const set = (k: keyof FalseFreightValue) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onChange({ ...value, [k]: e.target.value })
  if (error) return <p role="alert" className="text-sm text-red-700">{error}</p>
  if (!context) return <p role="status" className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Cargando solicitudes…</p>
  if (!context.requests.length) return <p className="text-sm text-slate-600">Esta ruta no tiene solicitudes a las que cargar un falso flete.</p>
  const chosen = context.requests.find(r => r.id === value.request)
  return <fieldset disabled={disabled} className="grid gap-3 text-sm font-semibold text-slate-700 sm:grid-cols-2">
    <label>Solicitud *<select value={value.request} onChange={set('request')} className={field}>
      <option value="">Elija…</option>{context.requests.map(r => <option key={r.id} value={r.id}>{[r.request_number, r.client].filter(Boolean).join(' · ')}</option>)}</select>
      {chosen && <span className="mt-0.5 block text-xs font-normal text-slate-500">Se carga a {chosen.charge_to || 'la solicitud (sin OT ni OC/OS/RQ)'}</span>}</label>
    <label>Importe S/ (sin IGV) *<input inputMode="decimal" value={value.amount} onChange={set('amount')} placeholder="0.00" className={field} />
      <span className="mt-0.5 block text-xs font-normal text-slate-500">{context.freight > 0 ? `Flete acordado de la ruta: ${money(context.freight)} (solo referencia)` : 'Monto real que se paga o cuesta'}</span></label>
    <label>Causa *<select value={value.cause} onChange={set('cause')} className={field}>
      <option value="">Elija…</option>{FALSE_FREIGHT_CAUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
    <label>Documento de sustento<input value={value.document} onChange={set('document')} maxLength={100} placeholder="Opcional: factura, guía, correo…" className={field} /></label>
    <label className="sm:col-span-2">Motivo *<input value={value.reason} onChange={set('reason')} maxLength={500} placeholder="Qué pasó (mínimo 10 caracteres)" className={field} /></label>
    <p className="text-xs font-normal text-slate-500 sm:col-span-2">Se suma al costo del servicio y queda «Por aprobar» en Costos por ruta. Afecta la partida recién cuando Cierre económico lo aprueba.</p>
  </fieldset>
}

/** Pregunta «¿Genera falso flete?» para cancelar o anular una ruta: por defecto, no. value null = no genera. */
export function FalseFreightQuestion({ dispatchId, value, onChange, disabled }: {
  dispatchId: string; value: FalseFreightValue | null; onChange: (v: FalseFreightValue | null) => void; disabled?: boolean
}) {
  return <section className="space-y-3 rounded-lg border border-slate-200 p-3">
    <div role="radiogroup" aria-label="¿Genera falso flete?" className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-sm font-semibold text-slate-800">¿Genera falso flete?</span>
      {([[false, 'No'], [true, 'Sí, registrar']] as const).map(([yes, label]) => <button key={label} type="button" role="radio" aria-checked={(value !== null) === yes} disabled={disabled}
        onClick={() => onChange(yes ? value ?? EMPTY_FALSE_FREIGHT : null)}
        className={`min-h-10 rounded-lg border px-4 text-sm font-semibold ${(value !== null) === yes ? 'border-[#1F1D1B] bg-[#1F1D1B] text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>{label}</button>)}
    </div>
    {value === null ? <p className="text-xs text-slate-500">Si más adelante el transportista lo cobra, se puede registrar en Costos por ruta.</p>
      : <FalseFreightFields dispatchId={dispatchId} value={value} onChange={onChange} disabled={disabled} />}
  </section>
}

async function registerFalseFreight(dispatchId: string, value: FalseFreightValue) {
  const { data, error } = await createClient().rpc('false_freight_add', { p_dispatch_id: dispatchId, p: falseFreightPayload(value) })
  if (error) throw error
  if (!data?.success) throw new Error(data?.error || 'No se pudo registrar el falso flete')
}

/** Registro en una ruta ya identificada (panel de Costos por ruta o ruta suspendida elegida) */
export function FalseFreightForm({ dispatchId, onSaved, onCancel }: { dispatchId: string; onSaved: () => void; onCancel: () => void }) {
  const [value, setValue] = useState(EMPTY_FALSE_FREIGHT)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const missing = falseFreightError(value)
    if (missing) { toast.error(missing); return }
    setBusy(true)
    try { await registerFalseFreight(dispatchId, value); toast.success('Falso flete registrado: queda por aprobar'); onSaved() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return <div className="space-y-3">
    <FalseFreightFields dispatchId={dispatchId} value={value} onChange={setValue} disabled={busy} />
    <div className="flex justify-end gap-2">
      <button type="button" disabled={busy} onClick={onCancel} className="min-h-10 rounded-lg border border-slate-300 px-3 text-sm font-semibold">Cancelar</button>
      <button type="button" disabled={busy} onClick={() => void save()} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#1F1D1B] px-3 text-sm font-semibold text-white disabled:opacity-50">
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Registrar falso flete</button>
    </div>
  </div>
}

export function AddFalseFreight({ dispatchId, onSaved }: { dispatchId: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="flex w-full items-center gap-1 rounded-lg border border-dashed border-slate-300 p-3 text-left text-sm font-semibold text-[#1F1D1B] hover:bg-slate-50">
    <Plus className="h-4 w-4" aria-hidden />Registrar falso flete</button>
  return <section aria-label="Registrar falso flete" className="rounded-lg border border-slate-300 p-3"><h3 className="mb-2 text-sm font-bold text-slate-800">Falso flete</h3>
    <FalseFreightForm dispatchId={dispatchId} onCancel={() => setOpen(false)} onSaved={() => { setOpen(false); onSaved() }} /></section>
}

type SuspendedRoute = { dispatch_id: string; dispatch_number: string; departure: string | null; plate: string | null; carrier: string | null; false_freight: number | null }
/** Falso flete de una ruta suspendida: esas rutas no están en la bandeja hasta que tienen uno */
export function SuspendedFalseFreightDialog({ from, to, onClose, onSaved }: { from: string; to: string; onClose: () => void; onSaved: () => void }) {
  const db = useMemo(() => createClient(), [])
  const [routes, setRoutes] = useState<SuspendedRoute[] | null>(null)
  const [error, setError] = useState('')
  const [route, setRoute] = useState<SuspendedRoute | null>(null)
  useEffect(() => {
    let alive = true
    void db.rpc('false_freight_suspended_routes', { p_from: from, p_to: to }).then(({ data, error: e }) => {
      if (!alive) return
      if (e) setError(errorMessage(e)); else setRoutes((data || []) as SuspendedRoute[])
    })
    return () => { alive = false }
  }, [db, from, to])
  const date = (v: string | null) => v ? new Date(v).toLocaleDateString('es-PE', { timeZone: 'America/Lima' }) : '—'
  return <Modal isOpen onClose={onClose} title={route ? `Falso flete · ruta ${route.dispatch_number}` : 'Falso flete de una ruta suspendida'} maxWidth="max-w-2xl">
    {route ? <FalseFreightForm dispatchId={route.dispatch_id} onCancel={() => setRoute(null)} onSaved={onSaved} />
      : error ? <p role="alert" className="text-sm text-red-700">{error}</p>
      : !routes ? <p role="status" className="text-sm text-slate-500">Cargando…</p>
      : !routes.length ? <p className="text-sm text-slate-600">No hay rutas suspendidas en el período de la bandeja. Cambie las fechas Desde y Hasta.</p>
      : <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">{routes.map(r => <li key={r.dispatch_id} className="flex flex-wrap items-center gap-2 px-3 py-2">
        <span className="min-w-0 flex-1"><b>Ruta {r.dispatch_number}</b> · {date(r.departure)} · {r.plate || 'Sin placa'}<span className="block text-xs text-slate-500">{r.carrier}{r.false_freight != null && ` · ya tiene falso flete por ${money(Number(r.false_freight))}`}</span></span>
        <button type="button" onClick={() => setRoute(r)} className="min-h-10 rounded-lg border border-slate-300 px-3 font-semibold text-[#1F1D1B] hover:bg-slate-50">Registrar</button></li>)}</ul>}
  </Modal>
}

/** Cancelar un despacho programado, con su falso flete si corresponde (un solo paso: si algo falla, no se cancela) */
export function SuspendDispatchDialog({ dispatch, onClose, onDone }: { dispatch: { id: string; dispatch_number: string | number }; onClose: () => void; onDone: () => void | Promise<void> }) {
  const [reason, setReason] = useState('')
  const [falseFreight, setFalseFreight] = useState<FalseFreightValue | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  const submit = async () => {
    if (running.current) return
    const missing = !reason.trim() ? 'Indique el motivo de la cancelación' : falseFreight && falseFreightError(falseFreight)
    if (missing) { setError(missing); return }
    running.current = true; setBusy(true); setError('')
    try {
      const { data, error: e } = await createClient().rpc('dispatch_suspend', { p_dispatch_id: dispatch.id, p_reason: reason.trim(), p_false_freight: falseFreight && falseFreightPayload(falseFreight) })
      if (e) throw e
      if (!data?.success) throw new Error(data?.error || 'No se pudo cancelar')
      toast.success('Despacho cancelado: se liberó la partida y las solicitudes volvieron a Por asignar.' + (falseFreight ? ' El falso flete quedó por aprobar.' : ''))
      await onDone()
    } catch (e) { setError(errorMessage(e)) } finally { running.current = false; setBusy(false) }
  }
  return <Modal isOpen onClose={() => { if (!running.current) onClose() }} title={`Cancelar despacho ${dispatch.dispatch_number}`} maxWidth="max-w-2xl"
    footer={<div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={busy} onClick={onClose} className="min-h-11 rounded-lg border px-4 text-sm">Volver</button>
      <button type="button" disabled={busy} onClick={() => void submit()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Cancelar despacho</button></div>}>
    <div className="space-y-4 text-sm">
      <p className="text-slate-700">Se libera la reserva de la partida y el flete, y las solicitudes vuelven a Por asignar para programarse de nuevo.</p>
      <label className="block font-semibold text-slate-800">Motivo de la cancelación *<textarea value={reason} onChange={e => setReason(e.target.value)} disabled={busy} maxLength={500} rows={2}
        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
      <FalseFreightQuestion dispatchId={dispatch.id} value={falseFreight} onChange={setFalseFreight} disabled={busy} />
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
    </div>
  </Modal>
}
