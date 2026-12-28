'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, Lock, PackageCheck, PackageSearch, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { CONTENT_KIND_LABEL, contentKind, contentShort, namedComponents, type ContentKind, type RequestContent } from '@/lib/request-content'

// Contenido del despacho: Transporte registra la OT madre y Despacho confirma aquí si sale la madre, un subcontrato, un
// error o una garantía. La base valida permiso, familia de la OT, picking y salida (confirm_request_content).

type Option = { id: string; code: string; type: string; garantia_id: string | null; destination: string | null; selected: boolean; used_in: string | null }
type Data = {
  request: { id: string; request_number: string; ot: string; client: string | null; delivery_address: string | null; required_at: string | null }
  content: RequestContent; locked: string | null; can_confirm: boolean; picking: boolean; released: boolean; erp_warranties: string[]; options: Option[]
}
const db = createClient()
const when = (v: string) => new Date(v).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

/** Estado del contenido de varias solicitudes; se refresca con reload(). */
export function useRequestContent(requests: string[]) {
  const key = requests.slice().sort().join(',')
  const [state, setState] = useState<{ items: Record<string, RequestContent>; canConfirm: boolean }>({ items: {}, canConfirm: false })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!key) return
    let alive = true
    void Promise.resolve(db.rpc('request_content_states', { p_requests: key.split(',') })).then(({ data }) => {
      if (alive && data?.success) setState({ canConfirm: !!data.can_confirm, items: Object.fromEntries((data.items as RequestContent[]).map(i => [i.id, i])) })
    })
    return () => { alive = false }
  }, [key, tick])
  const reload = useCallback(() => setTick(t => t + 1), [])
  return { ...state, reload }
}

/** Insignia: «Por confirmar» (abre la ventana a quien puede confirmar) o lo confirmado. Nada si no aplica. */
export function ContentBadge({ item, canConfirm, onOpen, iconOnly }: { item?: RequestContent; canConfirm?: boolean; onOpen?: (id: string) => void; iconOnly?: boolean }) {
  if (!item || (item.state !== 'POR_CONFIRMAR' && item.state !== 'CONFIRMADO')) return null
  const pending = item.state === 'POR_CONFIRMAR', text = contentShort(item.components, item.state)
  const title = pending ? `Contenido por confirmar: ${canConfirm ? 'pulse para indicar qué se despacha' : 'lo confirma Despacho; el almacén recibe la solicitud después'}` : `Contenido confirmado por ${item.confirmed_by}: ${namedComponents(item.components).map(c => c.code).join(' · ')}`
  const cls = `inline-flex h-5 shrink-0 items-center justify-center gap-1 rounded-full text-[11px] font-semibold ring-1 ${iconOnly ? 'w-5' : 'px-2'} ${pending ? 'bg-yellow-50 text-yellow-900 ring-yellow-400' : 'bg-emerald-50 text-emerald-800 ring-emerald-200'}`
  const body = <>{pending ? <PackageSearch aria-hidden className="h-3 w-3" /> : <PackageCheck aria-hidden className="h-3 w-3" />}{!iconOnly && text}</>
  return pending && canConfirm && onOpen
    ? <button type="button" onClick={() => onOpen(item.id)} title={title} aria-label={title} className={`${cls} hover:bg-yellow-100`}>{body}</button>
    : <span role="img" title={title} aria-label={title} className={cls}>{body}</span>
}

async function fetchOptions(requestId: string): Promise<{ data: Data | null; error: string }> {
  const { data, error } = await db.rpc('request_content_options', { p_request: requestId })
  return error || !data?.success ? { data: null, error: data?.error || error?.message || 'No se pudo cargar el contenido' } : { data: data as Data, error: '' }
}

export function ConfirmarContenido({ requestId, onClose, onSaved }: { requestId: string | null; onClose: () => void; onSaved?: () => void }) {
  return requestId ? <Dialog key={requestId} requestId={requestId} onClose={onClose} onSaved={onSaved} /> : null
}

function Dialog({ requestId, onClose, onSaved }: { requestId: string; onClose: () => void; onSaved?: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    void fetchOptions(requestId).then(({ data: d, error: e }) => {
      if (!alive) return
      if (!d) { setError(e); return }
      setData(d)
      const current = d.options.filter(o => o.selected)
      // La OT madre viene puesta desde la solicitud sin que nadie lo decida: se pide marcarla, salvo que ya se confirmó o empezó el picking
      const undecided = d.can_confirm && !d.locked && d.content.state !== 'CONFIRMADO' && !d.picking && current.every(o => contentKind(o.code, o.type) === 'CONTRATO')
      setPicked(new Set(undecided ? [] : current.map(o => o.id)))
    })
    return () => { alive = false }
  }, [requestId])

  const options = useMemo(() => data?.options || [], [data])
  const errorOf = useMemo(() => new Map(options.filter(o => o.garantia_id).map(o => [o.garantia_id!, o])), [options])
  // El Error de una garantía va con ella: solo se lista aparte si se marcó sin la garantía
  const rows = options.filter(o => !(o.garantia_id && options.some(g => g.id === o.garantia_id)))
  const readOnly = !data || !data.can_confirm || Boolean(data.locked)
  const list = rows.filter(o => readOnly ? picked.has(o.id) : contentKind(o.code, o.type) === 'CONTRATO' || picked.has(o.id) || o.code.toUpperCase().includes(query.trim().toUpperCase()))
  const before = new Set(options.filter(o => o.selected).map(o => o.id))
  const finalIds = rows.filter(o => picked.has(o.id)).flatMap(o => [o.id, ...(errorOf.has(o.id) ? [errorOf.get(o.id)!.id] : [])])
  const changed = finalIds.length !== before.size || finalIds.some(id => !before.has(id))
  const confirmed = data?.content.state === 'CONFIRMADO'
  const needsReason = Boolean(data?.picking && changed)
  const destinations = new Set(rows.filter(o => picked.has(o.id) && o.destination).map(o => o.destination))
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const save = async () => {
    setSaving(true); setError('')
    try {
      const { data: r, error: e } = await db.rpc('confirm_request_content', { p_request: requestId, p_components: finalIds, p_reason: reason.trim() || null })
      if (e || !r?.success) { setError(r?.error || e?.message || 'No se pudo confirmar'); return }
      toast.success(`${data!.request.request_number}: contenido confirmado (${contentShort((r.content as RequestContent).components)})`)
      onSaved?.(); onClose()
    } finally { setSaving(false) }
  }
  const created = async (id: string) => { const r = await fetchOptions(requestId); if (r.data) setData(r.data); else setError(r.error); setPicked(p => new Set(p).add(id)) }

  const groups: [ContentKind, string][] = [['CONTRATO', 'OT madre'], ['SUBCONTRATO', 'Subcontratos'], ['ERROR', 'Errores'], ['GARANTIA', 'Garantías']]
  return <Modal isOpen onClose={() => { if (!saving) onClose() }} title={`Contenido del despacho${data ? ` · ${data.request.request_number}` : ''}`} maxWidth="max-w-2xl"
    footer={data && !readOnly ? <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-slate-700">{finalIds.length ? <>Se despacha: <b className="text-[#1F1D1B]">{contentShort(options.filter(o => finalIds.includes(o.id) && !(o.garantia_id && finalIds.includes(o.garantia_id))))}</b></> : 'Marque qué se despacha'}</p>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} disabled={saving} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm font-medium text-slate-700">Cancelar</button>
        <button type="button" onClick={() => void save()} disabled={saving || !finalIds.length || (confirmed && !changed) || (needsReason && reason.trim().length < 10)}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-semibold text-white disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" />}{confirmed ? 'Guardar cambio' : 'Confirmar contenido'}</button>
      </div>
    </div> : undefined}>
    {!data ? error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Cargando la OT…</p>
      : <div className="space-y-4 text-sm">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="font-bold text-[#1F1D1B]">OT {data.request.ot}{data.request.client ? ` · ${data.request.client}` : ''}</p>
          <p className="text-xs text-slate-600">{data.request.delivery_address || 'Sin destino'}{data.request.required_at ? ` · atención ${when(data.request.required_at)}` : ''}</p>
        </div>
        {confirmed && <p className="flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />Confirmado por {data.content.confirmed_by} el {when(data.content.confirmed_at!)}{data.content.reason ? ` · ${data.content.reason}` : ''}</p>}
        {data.content.changed_after && <p className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />La solicitud se editó después de confirmar y su contenido cambió. Confírmelo de nuevo.</p>}
        {data.locked && <p className="flex items-start gap-2 rounded-lg bg-slate-100 p-3 text-slate-700"><Lock className="mt-0.5 h-4 w-4 shrink-0" />{data.locked}</p>}
        {!data.locked && !data.can_confirm && <p className="flex items-start gap-2 rounded-lg bg-slate-100 p-3 text-slate-700"><Lock className="mt-0.5 h-4 w-4 shrink-0" />Lo confirma el Supervisor de Despacho, el Jefe de Distribución o un administrador.</p>}
        {!readOnly && data.picking && <p className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{data.released ? 'El almacén ya liberó el Packing List: para cambiar el contenido debe reabrirlo.' : 'El picking ya empezó: puede agregar contenido con un motivo, pero no quitar lo que ya estaba.'}</p>}

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-900">{readOnly ? 'Contenido registrado' : '¿Qué se despacha?'}</h3>
            {!readOnly && rows.length > 8 && <label className="relative"><span className="sr-only">Buscar código</span><Search aria-hidden className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar: S003, E014…" className="h-9 w-48 rounded-lg border border-slate-300 pl-8 pr-2 text-sm" /></label>}
          </div>
          {groups.map(([kind, title]) => {
            const items = list.filter(o => contentKind(o.code, o.type) === kind)
            if (!items.length) return null
            return <fieldset key={kind} disabled={readOnly || saving}>
              <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</legend>
              <div className="grid max-h-56 gap-1.5 overflow-y-auto sm:grid-cols-2">
                {items.map(o => <label key={o.id} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 ${picked.has(o.id) ? 'border-blue-500 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                  <input type="checkbox" checked={picked.has(o.id)} onChange={() => toggle(o.id)} className="h-4 w-4 shrink-0" />
                  <span className="min-w-0"><b className="block text-slate-900">{o.code}</b>
                    {(errorOf.has(o.id) || o.used_in) && <span className="block truncate text-xs text-slate-500" title={o.used_in ? `También en ${o.used_in}` : undefined}>{[errorOf.has(o.id) && `Va con su error ${errorOf.get(o.id)!.code}`, o.used_in && `También en ${o.used_in}`].filter(Boolean).join(' · ')}</span>}
                  </span>
                </label>)}
              </div>
            </fieldset>
          })}
          {readOnly && !list.length && <p className="text-slate-500">Sin componentes registrados.</p>}
          {!readOnly && query && list.length === 1 && <p className="text-xs text-slate-500">Ningún código coincide con la búsqueda.</p>}
          {destinations.size > 1 && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Lo marcado tiene destinos distintos en Contratos. Todo irá al destino de la solicitud.</p>}
        </div>

        {!readOnly && !data.released && <NuevoCodigo data={data} onCreated={created} />}
        {!readOnly && (needsReason || confirmed) && <label className="block text-xs font-medium text-slate-700">Motivo del cambio{needsReason ? ' (obligatorio, mínimo 10 caracteres)' : ' (opcional)'}
          <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} maxLength={500} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" /></label>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      </div>}
  </Modal>
}

const PREFIX = { SUBCONTRATO: 'S', ERROR: 'E', GARANTIA: 'G' } as const
type NewKind = keyof typeof PREFIX

/** Registra un código que falta en la OT, sin partida. La garantía se une a un Error existente o crea el siguiente. */
function NuevoCodigo({ data, onCreated }: { data: Data; onCreated: (id: string) => Promise<void> }) {
  const [kind, setKind] = useState<NewKind | null>(null)
  const [suffix, setSuffix] = useState('')
  const [linked, setLinked] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const open = (k: NewKind, value = '') => { setKind(k); setSuffix(value); setLinked(''); setError('') }
  const valid = kind && new RegExp(`^${PREFIX[kind]}\\d{1,6}$`).test(suffix)
  const freeErrors = data.options.filter(o => contentKind(o.code, o.type) === 'ERROR' && !o.garantia_id)
  const save = async () => {
    if (!kind || !valid || saving) return
    setSaving(true); setError('')
    try {
      const { data: r, error: e } = await db.rpc('request_content_create', { p_request: data.request.id, p_type: kind, p_suffix: suffix, p_error: linked || null })
      if (e || !r?.success) { setError(r?.error || e?.message || 'No se pudo registrar'); return }
      toast.success(`${r.code} registrado${r.error_code ? ` con su error ${r.error_code}` : ''}. Falta confirmar el contenido.`)
      setKind(null); await onCreated(r.id)
    } finally { setSaving(false) }
  }
  return <div className="rounded-lg border border-dashed border-slate-300 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-xs font-medium text-slate-600">¿Falta un código?</span>
      {(Object.keys(PREFIX) as NewKind[]).map(k => <button key={k} type="button" disabled={saving} onClick={() => open(k)} aria-pressed={kind === k}
        className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold ${kind === k ? 'border-[#1F1D1B] bg-[#1F1D1B] text-white' : 'border-slate-300 bg-white text-[#1F1D1B] hover:bg-slate-50'}`}><Plus className="h-3.5 w-3.5" />{CONTENT_KIND_LABEL[k]}</button>)}
    </div>
    {data.erp_warranties.length > 0 && <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">Garantías de esta OT en el ERP, sin registrar aquí:
      {data.erp_warranties.map(code => <button key={code} type="button" onClick={() => open('GARANTIA', code.match(/-(G\d+)$/i)?.[1]?.toUpperCase() || '')} className="rounded border border-orange-200 bg-orange-50 px-1.5 py-0.5 font-semibold text-orange-800 hover:bg-orange-100">{code}</button>)}</p>}
    {kind && <div className="mt-3 flex flex-wrap items-end gap-3">
      <label className="text-xs font-medium text-slate-700">Código
        <span className="mt-1 flex overflow-hidden rounded-lg border border-slate-300"><span className="border-r bg-slate-100 px-2.5 py-2 text-sm text-slate-500">{data.request.ot}-</span>
          <input autoFocus value={suffix} maxLength={7} placeholder={kind === 'GARANTIA' ? 'G01' : `${PREFIX[kind]}001`} onChange={e => { setSuffix(e.target.value.toUpperCase().replace(/\s/g, '')); setError('') }} className="w-24 px-2.5 py-2 text-sm outline-none" /></span></label>
      {kind === 'GARANTIA' && <label className="text-xs font-medium text-slate-700">Su error de contrato
        <select value={linked} onChange={e => setLinked(e.target.value)} className="mt-1 block h-[38px] rounded-lg border border-slate-300 bg-white px-2 text-sm"><option value="">Crear el siguiente código</option>{freeErrors.map(o => <option key={o.id} value={o.id}>{o.code}</option>)}</select></label>}
      <button type="button" disabled={!valid || saving} onClick={() => void save()} className="inline-flex h-[38px] items-center gap-1.5 rounded-lg bg-[#1F1D1B] px-3 text-xs font-semibold text-white disabled:opacity-50">{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Registrar</button>
      <p className="w-full text-xs text-slate-500">{kind === 'GARANTIA' ? 'Si el ERP ya tiene el error de esta garantía, elíjalo para no crear otro código. ' : ''}Hereda cliente y destino de la OT madre, sin partida propia.</p>
    </div>}
    {error && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-700">{error}</p>}
  </div>
}

/** Aviso en el formulario de la solicitud: quién decide el contenido y qué pasa si se cambia algo ya confirmado. */
export function AvisoContenido({ requestId }: { requestId: string | null }) {
  const ids = useMemo(() => (requestId ? [requestId] : []), [requestId])
  const content = useRequestContent(ids)
  const item = requestId ? content.items[requestId] : undefined
  return item?.state === 'CONFIRMADO'
    ? <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">Contenido confirmado por {item.confirmed_by}: <b>{contentShort(item.components)}</b>. Si lo cambia aquí, Despacho tendrá que confirmarlo de nuevo.</p>
    : <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">Elija solo la OT madre: de ella sale la partida. <b>Despacho confirma después</b> si sale la madre, un subcontrato, un error o una garantía, y recién ahí la recibe el almacén.</p>
}
