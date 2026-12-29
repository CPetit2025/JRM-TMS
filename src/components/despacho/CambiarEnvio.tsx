'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { AlertTriangle, Ban, CheckCircle2, Copy, Loader2, Lock, Package, Truck, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { askReason } from '@/components/ui/reason-dialog'
import { createClient } from '@/lib/supabase/client'
import { errorMessage, money } from '@/lib/caja'
import { cellDateTime } from '@/lib/table-format'
import { PURCHASE_FILES, uploadPurchaseMail } from '@/lib/route-purchase'
import { EMPTY_SHIPMENT, SHIPMENT_KIND, shipmentCost, shipmentGap, shipmentMail, shipmentPayload, type ShipmentForm, type ShipmentKind } from '@/lib/shipment-change'

// Cambiar forma de envío: el transporte pedido no se ejecutó y la carga salió de otra manera (o no salió).
// La base valida permiso, partida, almacén y ruta (shipment_change).

type RouteOption = { id: string; number: string; status: string; plate: string; driver: string | null; scheduled_at: string; open: boolean; stops: string | null }
type Change = { id: string; kind: ShipmentKind; label: string; reason: string; shipped_at: string | null; cost_pen: number; receipt_path: string | null; details: Record<string, string>; created_at: string; by: string | null; previous_number: string | null }
type Context = {
  can_change: boolean; locked: string | null; budget: number | null; routes: RouteOption[]; change: Change | null
  request: { id: string; request_number: string; ot: string | null; client: string | null; status: string; required_at: string | null; pickup: string; delivery: string; has_contract: boolean; content: string | null }
  dispatch: { id: string; number: string; status: string; modalidad: string; plate: string | null; driver: string | null } | null
  outsourcing: { id: string; number: number; to: string | null; cc: string | null; providers: string | null } | null
}
type Result = { label: string; warning: string | null; dispatch_number: string | null; previous_dispatch_number: string | null }
const db = createClient()
const ICON: Record<ShipmentKind, ReactNode> = { PERSONAL: <UserRound className="h-5 w-5" />, ENCOMIENDA: <Package className="h-5 w-5" />, UNIDAD_JRM: <Truck className="h-5 w-5" />, NO_ENVIADO: <Ban className="h-5 w-5" /> }
const input = 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100'
const secondary = 'inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50'
const primary = 'inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-semibold text-white hover:bg-[#45413D] disabled:opacity-50'

function Field({ label, optional, className, children }: { label: string; optional?: boolean; className?: string; children: ReactNode }) {
  return <label className={`block text-xs font-medium text-slate-700 ${className || ''}`}>{label}{optional && <span className="font-normal text-slate-500"> (opcional)</span>}{children}</label>
}
const Notice = ({ tone, icon, children }: { tone: string; icon: ReactNode; children: ReactNode }) => <p className={`flex items-start gap-2 rounded-lg p-3 ${tone}`}><span className="mt-0.5 shrink-0">{icon}</span><span className="min-w-0">{children}</span></p>

export function CambiarEnvio({ requestId, onClose, onSaved }: { requestId: string | null; onClose: () => void; onSaved?: () => void }) {
  return requestId ? <Dialog key={requestId} requestId={requestId} onClose={onClose} onSaved={onSaved} /> : null
}

function Dialog({ requestId, onClose, onSaved }: { requestId: string; onClose: () => void; onSaved?: () => void }) {
  const [data, setData] = useState<Context | null>(null)
  const [form, setForm] = useState<ShipmentForm>(EMPTY_SHIPMENT)
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const uploaded = useRef<{ file: File; path: string } | null>(null)
  const set = (patch: Partial<ShipmentForm>) => { setForm(f => ({ ...f, ...patch })); setError('') }

  useEffect(() => {
    let alive = true
    void Promise.resolve(db.rpc('shipment_change_context', { p_request: requestId })).then(({ data: d, error: e }) => {
      if (!alive) return
      if (e || !d?.success) setError(d?.error || e?.message || 'No se pudo cargar la solicitud')
      else setData(d as Context)
    })
    return () => { alive = false }
  }, [requestId])

  const gap = shipmentGap(form, !!file), cost = shipmentCost(form)
  const overBudget = !!data?.request.has_contract && cost > 0 && cost > Number(data.budget ?? 0)
  const editable = !!data && data.can_change && !data.locked && !result
  const carried = form.kind === 'PERSONAL' || form.kind === 'ENCOMIENDA'

  const save = async () => {
    if (saving || gap || !data) return
    setSaving(true); setError('')
    try {
      const receipt = carried && file ? await uploadPurchaseMail(db, file, uploaded) : null
      const { data: r, error: e } = await db.rpc('shipment_change', { p_request: requestId, p: shipmentPayload(form, receipt) })
      if (e || !r?.success) { setError(r?.error || e?.message || 'No se pudo guardar'); return }
      toast.success(`${data.request.request_number}: ${r.label}`)
      setResult(r as Result); onSaved?.()
    } catch (e) { setError(errorMessage(e)) } finally { setSaving(false) }
  }
  const undo = async () => {
    const reason = await askReason({ title: 'Anular el cambio de envío', description: 'La solicitud vuelve a «Aprobada» y se libera la partida. El registro queda en el historial.', minLength: 10, confirmLabel: 'Anular cambio' })
    if (!reason) return
    setSaving(true); setError('')
    try {
      const { data: r, error: e } = await db.rpc('shipment_change_void', { p_request: requestId, p_reason: reason })
      if (e || !r?.success) { setError(r?.error || e?.message || 'No se pudo anular'); return }
      toast.success('Cambio de envío anulado'); onSaved?.(); onClose()
    } finally { setSaving(false) }
  }
  const openReceipt = async (path: string) => {
    const { data: s, error: e } = await db.storage.from('outsourcing').createSignedUrl(path, 120)
    if (e) toast.error(errorMessage(e)); else window.open(s.signedUrl, '_blank', 'noopener,noreferrer')
  }

  const change = data?.change, current = data?.dispatch
  const canUndo = !!change && data!.can_change && current?.status === 'PROGRAMADO' && (change.kind === 'PERSONAL' || change.kind === 'ENCOMIENDA')
  return <Modal isOpen onClose={() => { if (!saving) onClose() }} title={`Cambiar forma de envío${data ? ` · ${data.request.request_number}` : ''}`} maxWidth="max-w-3xl"
    footer={editable ? <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-slate-600">{gap || (overBudget ? 'El costo supera la partida disponible' : 'Listo para guardar')}</p>
      <div className="flex gap-2"><button type="button" onClick={onClose} disabled={saving} className={secondary}>Cancelar</button>
        <button type="button" onClick={() => void save()} disabled={saving || !!gap || overBudget} className={primary}>{saving && <Loader2 className="h-4 w-4 animate-spin" />}Guardar cambio</button></div>
    </div> : <div className="flex justify-end gap-2">{canUndo && !result && <button type="button" onClick={() => void undo()} disabled={saving} className={secondary}>Anular este cambio</button>}<button type="button" onClick={onClose} className={primary}>Cerrar</button></div>}>
    {!data ? error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Cargando la solicitud…</p>
      : <div className="space-y-4 text-sm">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="font-bold text-[#1F1D1B]">{data.request.ot ? `OT ${data.request.ot}` : 'Sin OT'}{data.request.client ? ` · ${data.request.client}` : ''}</p>
          <p className="text-xs text-slate-600">{data.request.delivery || 'Sin destino'}{data.request.required_at ? ` · atención ${cellDateTime(data.request.required_at)}` : ''}{data.outsourcing ? ` · ST-${data.outsourcing.number}` : ''}</p>
        </div>

        {result ? <Done data={data} result={result} reason={form.reason.trim()} rescheduled={form.kind === 'NO_ENVIADO' && form.next === 'REPROGRAMAR'} />
          : change && data.locked && (change.kind !== 'NO_ENVIADO' || data.request.status === 'CANCELADA') ? <Registered change={change} onReceipt={path => void openReceipt(path)} />
          : data.locked ? <Notice tone="bg-slate-100 text-slate-700" icon={<Lock className="h-4 w-4" />}>{data.locked}</Notice>
          : !data.can_change ? <Notice tone="bg-slate-100 text-slate-700" icon={<Lock className="h-4 w-4" />}>Lo registra el Supervisor de Transporte o un administrador.</Notice>
          : <>
            {current && <Notice tone="bg-amber-50 text-amber-900" icon={<AlertTriangle className="h-4 w-4" />}>Al guardar se cancela la ruta programada <b>{current.number}</b> ({current.driver || current.plate}) y se libera su partida.</Notice>}
            <fieldset disabled={saving}>
              <legend className="mb-2 font-semibold text-slate-900">¿Cómo se envió?</legend>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {(Object.keys(SHIPMENT_KIND) as ShipmentKind[]).map(k => <label key={k} className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 focus-within:ring-2 focus-within:ring-[#1F1D1B] ${form.kind === k ? 'border-[#1F1D1B] bg-[#F5F4F2]' : 'border-slate-200 hover:bg-slate-50'}`}>
                  <input type="radio" name="shipment-kind" className="sr-only" checked={form.kind === k} onChange={() => { setForm({ ...EMPTY_SHIPMENT, kind: k, reason: form.reason, at: form.at }); setFile(null); setError('') }} />
                  <span className="text-[#1F1D1B]">{ICON[k]}</span><b className="text-slate-900">{SHIPMENT_KIND[k].label}</b><span className="text-xs text-slate-600">{SHIPMENT_KIND[k].hint}</span>
                </label>)}
              </div>
            </fieldset>

            {form.kind && <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
              {form.kind === 'PERSONAL' && <>
                <Field label="Nombre completo" className="sm:col-span-2"><input className={input} maxLength={120} value={form.name} onChange={e => set({ name: e.target.value })} /></Field>
                <Field label="DNI o carné"><input className={input} maxLength={12} value={form.document} onChange={e => set({ document: e.target.value.replace(/\s/g, '') })} /></Field>
                <Field label="Teléfono"><input className={input} type="tel" maxLength={20} value={form.phone} onChange={e => set({ phone: e.target.value })} /></Field>
                <Field label="Cargo o área"><input className={input} maxLength={80} placeholder="Montaje, residente de obra…" value={form.role} onChange={e => set({ role: e.target.value })} /></Field>
                <Field label="Cómo viajó" optional><input className={input} maxLength={120} placeholder="Bus, vuelo, camioneta de obra…" value={form.travel} onChange={e => set({ travel: e.target.value })} /></Field>
              </>}
              {form.kind === 'ENCOMIENDA' && <>
                <Field label="Agencia"><input className={input} maxLength={120} value={form.name} onChange={e => set({ name: e.target.value })} /></Field>
                <Field label="RUC de la agencia" optional><input className={input} inputMode="numeric" maxLength={11} value={form.ruc} onChange={e => set({ ruc: e.target.value.replace(/\D/g, '') })} /></Field>
                <Field label="N.º de guía de la agencia"><input className={input} maxLength={60} value={form.tracking} onChange={e => set({ tracking: e.target.value })} /></Field>
                <Field label="Quién recoge en destino" optional><input className={input} maxLength={120} value={form.receiver} onChange={e => set({ receiver: e.target.value })} /></Field>
              </>}
              {carried && <>
                <Field label="Fecha y hora de envío (Lima)"><input className={input} type="datetime-local" value={form.at} onChange={e => set({ at: e.target.value })} /></Field>
                <Field label="Costo sin IGV (S/)" optional={form.kind === 'PERSONAL'}><input className={input} inputMode="decimal" placeholder="0.00" value={form.cost} onChange={e => set({ cost: e.target.value.replace(/[^\d.,]/g, '') })} />
                  {data.request.has_contract && <span className={`mt-1 block text-xs font-normal ${overBudget ? 'text-red-700' : 'text-slate-500'}`}>Partida disponible: {money(Number(data.budget ?? 0))}</span>}</Field>
                {(form.kind === 'ENCOMIENDA' || cost > 0) && <Field label="Comprobante · PDF, PNG o JPG de hasta 10 MB" className="sm:col-span-2"><input type="file" accept={PURCHASE_FILES} onChange={e => {
                  const next = e.target.files?.[0] || null
                  if (next && (next.size > 10485760 || !PURCHASE_FILES.split(',').includes(next.type))) { setFile(null); e.target.value = ''; setError('El comprobante debe ser PDF, PNG o JPG de hasta 10 MB'); return }
                  setFile(next); setError('') }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm" /></Field>}
              </>}
              {form.kind === 'UNIDAD_JRM' && <RoutePicker data={data} value={form.dispatchId} onChange={dispatchId => set({ dispatchId })} />}
              {form.kind === 'NO_ENVIADO' && <>
                <Field label="Qué pasa con la solicitud"><select className={input} value={form.next} onChange={e => set({ next: e.target.value as ShipmentForm['next'] })}><option value="">Seleccione…</option><option value="REPROGRAMAR">Se reprograma</option><option value="CANCELAR">Se cancela</option></select></Field>
                {form.next === 'REPROGRAMAR' && <Field label="Nueva fecha y hora de atención"><input className={input} type="datetime-local" value={form.requiredAt} onChange={e => set({ requiredAt: e.target.value })} /></Field>}
              </>}
              <Field label="Motivo del cambio (mínimo 10 caracteres)" className="sm:col-span-2"><textarea rows={2} maxLength={500} value={form.reason} onChange={e => set({ reason: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></Field>
            </fieldset>}
            {carried && <p className="text-xs text-slate-600">Se crea un viaje sin unidad: se cierra con la guía firmada y el Packing List, y el costo se carga a la OT.</p>}
            {data.outsourcing && form.kind && <p className="text-xs text-slate-600">{form.kind === 'NO_ENVIADO' && form.next === 'REPROGRAMAR' ? `La ST-${data.outsourcing.number} sigue abierta para la nueva fecha.` : `La ST-${data.outsourcing.number} queda como no ejecutada.`} Al guardar verá el correo listo para Compras.</p>}
          </>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      </div>}
  </Modal>
}

function RoutePicker({ data, value, onChange }: { data: Context; value: string; onChange: (id: string) => void }) {
  const closed = data.routes.filter(r => !r.open), open = data.routes.filter(r => r.open)
  return <div className="space-y-2 sm:col-span-2">
    <Field label="Ruta que la llevó"><select className={input} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{closed.length ? 'Seleccione…' : 'No hay rutas cerradas en los últimos 30 días'}</option>
      {closed.map(r => <option key={r.id} value={r.id}>{[r.number, cellDateTime(r.scheduled_at), r.plate, r.driver, r.stops].filter(Boolean).join(' · ')}</option>)}
    </select></Field>
    <p className="text-xs text-slate-600">Aparecen las rutas que ya terminaron y aún no se liquidan. {open.length ? <>Si la ruta sigue abierta ({open.map(r => r.number).join(', ')}), use <Link href="/torre-control" className="font-semibold text-[#1F5C99] hover:underline">Agregar servicio en Torre de Control</Link>.</> : ''}</p>
  </div>
}

function Registered({ change, onReceipt }: { change: Change; onReceipt: (path: string) => void }) {
  const d = change.details, items: [string, ReactNode][] = [
    ['Forma de envío', change.label], ['Motivo', change.reason],
    ...(change.shipped_at ? [['Envío', cellDateTime(change.shipped_at)] as [string, ReactNode]] : []),
    ...([['DNI o carné', d.document], ['Teléfono', d.phone], ['Cargo o área', d.role], ['Cómo viajó', d.travel], ['RUC', d.ruc], ['Guía de la agencia', d.tracking], ['Recoge en destino', d.receiver]] as [string, string][]).filter(([, v]) => v),
    ...(change.kind === 'PERSONAL' || change.kind === 'ENCOMIENDA' ? [['Costo sin IGV', money(Number(change.cost_pen))] as [string, ReactNode]] : []),
    ...(change.previous_number ? [['Ruta reemplazada', change.previous_number] as [string, ReactNode]] : []),
    ['Registró', `${change.by || 'Usuario'} · ${cellDateTime(change.created_at)}`],
    ...(change.receipt_path ? [['Comprobante', <button key="r" type="button" onClick={() => onReceipt(change.receipt_path!)} className="font-semibold text-[#1F5C99] hover:underline">Ver comprobante</button>] as [string, ReactNode]] : []),
  ]
  return <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">{items.map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="break-words font-medium text-slate-900">{v}</dd></div>)}</dl>
}

function Done({ data, result, reason, rescheduled }: { data: Context; result: Result; reason: string; rescheduled: boolean }) {
  const [copied, setCopied] = useState('')
  const o = data.outsourcing
  const mail = o ? shipmentMail({ st: o.number, request: data.request.request_number, ot: data.request.ot, client: data.request.client, label: result.label, reason, rescheduled, providers: o.providers || (data.dispatch?.modalidad === 'TERCERO' ? data.dispatch.driver : null) }) : null
  const copy = async (label: string, text: string) => { try { await navigator.clipboard.writeText(text); setCopied(label) } catch { toast.error('El navegador no permitió copiar. Seleccione el texto y use Ctrl+C.') } }
  return <div className="space-y-4">
    <Notice tone="bg-emerald-50 text-emerald-900" icon={<CheckCircle2 className="h-4 w-4" />}><b>{result.label}.</b>{result.dispatch_number ? ` Viaje ${result.dispatch_number}.` : ''}{result.previous_dispatch_number ? ` Se canceló la ruta ${result.previous_dispatch_number}.` : ''}</Notice>
    {result.warning && <Notice tone="bg-amber-50 text-amber-900" icon={<AlertTriangle className="h-4 w-4" />}><b>Falta registrar la salida.</b> {result.warning} El viaje quedó programado: cuando se resuelva, registre la salida en <Link href="/torre-control" className="font-semibold underline">Torre de Control</Link>.</Notice>}
    {result.previous_dispatch_number && data.dispatch?.modalidad === 'TERCERO' && <Notice tone="bg-slate-100 text-slate-700" icon={<AlertTriangle className="h-4 w-4" />}>Si el proveedor cobra la cancelación, regístrelo como falso flete de la ruta {result.previous_dispatch_number} en <Link href="/despacho/documentos/economico" className="font-semibold text-[#1F5C99] hover:underline">Cierre económico</Link>.</Notice>}
    {mail && <section aria-label="Correo para Compras" className="space-y-2 rounded-lg border border-slate-200 p-3">
      <h3 className="font-semibold text-slate-900">Correo para Compras</h3>
      <p className="text-xs text-slate-600">El TMS no lo envía: cópielo y envíelo desde Outlook.</p>
      <dl className="text-xs text-slate-700"><div><dt className="inline font-semibold">Para: </dt><dd className="inline break-words">{o!.to || 'Compras'}</dd></div>{o!.cc && <div><dt className="inline font-semibold">CC: </dt><dd className="inline break-words">{o!.cc}</dd></div>}<div><dt className="inline font-semibold">Asunto: </dt><dd className="inline break-words">{mail.subject}</dd></div></dl>
      <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-sm text-slate-800">{mail.text}</pre>
      <div className="flex flex-wrap gap-2">{([['destinatarios', [o!.to, o!.cc].filter(Boolean).join('; ')], ['asunto', mail.subject], ['mensaje', mail.text]] as [string, string][]).filter(([, t]) => t).map(([label, text]) => <button key={label} type="button" onClick={() => void copy(label, text)} className={secondary}>{copied === label ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}Copiar {label}</button>)}</div>
    </section>}
  </div>
}
