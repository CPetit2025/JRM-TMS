'use client'

import Link from 'next/link'
import { Cut } from '@/components/ui/cut'
import { FormEvent, use, useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { TablePagination } from '@/components/ui/table-pagination'
import { usePagination } from '@/lib/use-pagination'
import { ArrowLeft, CheckCircle2, Loader2, PackagePlus, Printer, ScanLine, Search, Tag, Undo2 } from 'lucide-react'
import { usePermissions } from '@/hooks/usePermissions'
import { printPackageLabels, validatePackageLabelPrint } from '@/components/warehouse/print-package-labels'
import { loadPackageLabel, loadPackageLabels } from '@/lib/warehouse/load-package-label'
import { loadReceiptLpn } from '@/lib/warehouse/receipt-lpn'
import { buildBultoContentPdf, itemOf, printPdf } from '@/lib/warehouse/packing-list'
import { useLabelFormat } from '@/lib/warehouse/label-format'
import { CAMPAIGN_STATE, INVENTORY_TYPE, RESULT_STYLE, fmtDate, fmtN, type Campaign, type CountLine, type ExpectedLine, type SummaryRow } from '@/lib/warehouse/inventory'

type CreatedBultos = { package_codes: string[]; quantity_total: number; weight_total_kg: number | null }
const btn = 'inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-bold disabled:opacity-50'
const field = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal'
const lotKey = (r: { cod_producto: string; lote_key: string }) => `${r.cod_producto}|${r.lote_key}`
// Un LPN de inventario agrupa bultos con rótulo del mismo SKU, lote e ítem (lo vuelve a comprobar wh_count_consolidate_lpn)
const lpnKey = (l: CountLine) => `${l.cod_producto}|${l.lote_key}|${l.contract_code || ''}`
const lpnEligible = (l: CountLine) => l.origin === 'ROTULO' && !!l.package_code && !l.lpn_code
const WEIGHT_SOURCE = { STOCK_ERP: 'stock ERP del corte', MAESTRO_SKU: 'maestro de SKU' } as const

export default function WarehouseInventoryCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const { hasAccess } = usePermissions()
  const isSupervisor = hasAccess('almacen-supervisor') || hasAccess('almacen-inventario')
  const labelFormat = useLabelFormat('PAQUETE')
  const [camp, setCamp] = useState<Campaign | null>(null)
  const [lines, setLines] = useState<CountLine[]>([])
  const [summary, setSummary] = useState<SummaryRow[]>([])
  const [tab, setTab] = useState<'barrido' | 'cuadre'>('barrido')
  const [zone, setZone] = useState('')
  const [code, setCode] = useState('')
  const [search, setSearch] = useState('')
  const [expected, setExpected] = useState<ExpectedLine[]>([])
  const [pick, setPick] = useState<ExpectedLine | null>(null)
  const [rot, setRot] = useState({ qty: '', bultos: '1', doc: '' })
  const [checked, setChecked] = useState<string[]>([])
  const [unknown, setUnknown] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [bulkReason, setBulkReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const input = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    const db = createClient()
    const [b, l, s] = await Promise.all([db.rpc('wh_count_board', { p_campaign: id }), db.rpc('wh_count_lines_list', { p_campaign: id, p_limit: 100 }), db.rpc('wh_count_summary', { p_campaign: id })])
    const e = b.error || l.error || s.error
    if (e) { setError(e.message); return }
    const c = ((b.data || []) as Campaign[])[0] || null
    setCamp(c)
    // En revisión lo que sigue es el cuadre: se abre directamente esa pestaña
    if (c?.status === 'EN_REVISION') setTab(t => t === 'barrido' ? 'cuadre' : t)
    setLines((l.data || []) as CountLine[])
    setSummary((s.data || []) as SummaryRow[])
  }, [id])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load() }, [load])
  const summaryPager = usePagination(summary, 'almacen-inventario-cuadre')

  const run = async <T,>(fn: () => PromiseLike<{ data: unknown; error: { message: string } | null }>, ok: (d: T) => string) => {
    setBusy(true); setError(''); setMessage('')
    const { data, error } = await fn()
    if (error) setError(error.message.replace(/^SUPERA_STOCK: /, ''))
    else { setMessage(ok(data as T)); await load() }
    setBusy(false)
    requestAnimationFrame(() => input.current?.focus())
    return error ? null : data as T
  }
  const event = () => crypto.randomUUID()

  const scan = (e: FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    void run(() => createClient().rpc('wh_count_scan', { p_campaign: id, p_code: code.trim(), p_zone: zone || null, p_client_event_id: event() }),
      (d: { package_code: string; quantity: number; unit: string | null; other_bodega: boolean }) => `${d.package_code} contado · ${fmtN(d.quantity)} ${d.unit || ''}${d.other_bodega ? ' · figura en otra bodega' : ''}`)
      .then(d => { if (d) setCode('') })
  }
  const findExpected = async (e: FormEvent) => {
    e.preventDefault()
    const { data, error } = await createClient().rpc('wh_count_expected_search', { p_campaign: id, p_search: search.trim() || null })
    if (error) setError(error.message); else setExpected((data || []) as ExpectedLine[])
  }
  const labelRotulo = async (e: FormEvent, confirmOver = false) => {
    e.preventDefault()
    if (!pick) return
    try { validatePackageLabelPrint(labelFormat) } catch(e) { setError(e instanceof Error ? e.message : String(e)); return }
    const d = await run(() => createClient().rpc('wh_count_label_bultos', {
      p_campaign: id, p_linea: pick.linea, p_item_code: pick.item_code, p_qty_per_bulto: Number(rot.qty), p_bultos: Number(rot.bultos), p_zone: zone || null,
      p_ipt_doc: rot.doc.trim() || null, p_confirm_over: confirmOver, p_client_event_id: event(),
    }), (x: CreatedBultos) => `${x.package_codes.length} bulto(s) creados (${fmtN(x.quantity_total)} ${pick.unidad || ''}${x.weight_total_kg == null ? '' : ` · ${fmtN(x.weight_total_kg)} kg`}): pegue cada etiqueta en su bulto.`)
    if (d) {
      setRot({ qty: '', bultos: '1', doc: rot.doc }); setPick(null)
      try{await printPackageLabels(await loadPackageLabels(createClient(),d.package_codes),labelFormat)}catch(e){setError(e instanceof Error?e.message:String(e))}
    }
  }
  // Etiqueta del LPN + hoja de contenido, como en la recepción (la primera impresión se audita; luego, reimpresión con motivo).
  const printLpn = async (code: string) => {
    const db = createClient(), loaded = await loadReceiptLpn(db, code)
    if (!loaded) throw new Error(`No se encontró el LPN ${code}`)
    const { lpn, label } = loaded
    if (lpn.print_count > 0) {
      const reason = window.prompt(`Motivo de reimpresión de la etiqueta del LPN ${lpn.lpn_code}:`)
      if (!reason?.trim()) return
      const { error } = await db.rpc('wh_reprint_lpn_label', { p_lpn_code: lpn.lpn_code, p_reason: reason.trim() })
      if (error) throw error
    } else {
      const { error } = await db.rpc('wh_print_lpn_label', { p_lpn_id: lpn.id })
      if (error) throw error
    }
    await printPackageLabels([label], labelFormat)
    const { pdf } = await buildBultoContentPdf(lpn, { client_name: null, contract_code: label.contract_code || null, request_number: null }, { reception: true })
    await printPdf(pdf, `contenido-${lpn.lpn_code}.pdf`)
  }
  const consolidate = async () => {
    if (busy || checked.length < 2) return
    setBusy(true); setError(''); setMessage('')
    try {
      validatePackageLabelPrint(labelFormat)
      const { data, error } = await createClient().rpc('wh_count_consolidate_lpn', { p_campaign: id, p_package_codes: checked, p_client_event_id: event() })
      if (error) throw error
      const code = (data as { lpn_code: string }).lpn_code
      setChecked([]); setMessage(`LPN ${code} creado con ${checked.length} bultos. Se imprime su etiqueta y su hoja de contenido: péguelas en el pallet.`)
      await load()
      await printLpn(code)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const reprintLpn = async (code: string) => {
    if (busy) return
    setBusy(true); setError('')
    try { validatePackageLabelPrint(labelFormat); await printLpn(code) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const undoLpn = (lpnId: string, code: string) => {
    const reason = window.prompt(`Motivo para deshacer el LPN ${code} (sus bultos quedan sueltos con su etiqueta):`)
    if (reason?.trim()) void run(() => createClient().rpc('wh_lpn_undo', { p_lpn_id: lpnId, p_reason: reason.trim() }), () => `LPN ${code} deshecho.`)
  }
  const supersStock = /supera el stock del ERP/i.test(error)
  const reprint = async (l:CountLine) => {
    if(!l.package_code||busy)return
    const reason=window.prompt('Motivo de reimpresión de la etiqueta original:')
    if(!reason?.trim())return
    setBusy(true);setError('')
    try{
      validatePackageLabelPrint(labelFormat)
      const db=createClient(),label=await loadPackageLabel(db,l.package_code)
      const {error}=await db.rpc('wh_reprint_label',{p_package_code:label.package_code,p_reason:reason.trim()})
      if(error)throw error
      await printPackageLabels([label],labelFormat)
    }catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  const voidLine = (l: CountLine) => {
    const reason = window.prompt('Motivo para anular esta línea (si creó una etiqueta, el paquete también se anula):')
    if (reason?.trim()) void run(() => createClient().rpc('wh_count_void_line', { p_line: l.id, p_reason: reason }), () => 'Línea anulada.')
  }
  const unidentified = (e: FormEvent) => {
    e.preventDefault()
    void run(() => createClient().rpc('wh_count_unidentified', { p_campaign: id, p_note: unknown, p_zone: zone || null, p_client_event_id: event() }), () => 'Bulto no identificado registrado para supervisión.')
      .then(d => { if (d) setUnknown('') })
  }
  const toReview = () => { if (window.confirm('¿Terminar el conteo general? Solo se podrán contar los lotes que se manden a reconteo.')) void run(() => createClient().rpc('wh_count_to_review', { p_campaign: id }), () => 'Campaña en revisión.') }
  const recount = () => {
    const lots = summary.filter(r => selected.has(lotKey(r))).map(r => ({ cod_producto: r.cod_producto, lote_key: r.lote_key }))
    void run(() => createClient().rpc('wh_count_recount', { p_campaign: id, p_lots: lots }), () => `${lots.length} lote(s) en reconteo: deben contarlos operarios distintos.`).then(() => setSelected(new Set()))
  }
  const close = () => {
    if (!window.confirm('¿Cerrar el inventario? Se liberan los paquetes retenidos y la bodega vuelve a operar.')) return
    void run(() => createClient().rpc('wh_count_close', { p_campaign: id, p_reasons: reasons }), (d: { released_packages: number }) => `Inventario cerrado. ${d.released_packages} paquete(s) liberados para picking.`)
  }

  const cancel = () => {
    const reason = window.prompt('Motivo de la anulación (queda registrado; la campaña no genera cuadre y se libera lo retenido):')
    if (!reason?.trim()) return
    if (!window.confirm(`¿Anular el inventario ${camp?.code}? No se puede revertir.`)) return
    void run(() => createClient().rpc('wh_count_cancel', { p_campaign: id, p_reason: reason }), () => 'Inventario anulado: la bodega queda sin restricciones de esta campaña.')
  }
  const reopen = () => { if (window.confirm('¿Volver a conteo? Se podrá seguir contando todos los lotes.')) void run(() => createClient().rpc('wh_count_reopen', { p_campaign: id }), () => 'La campaña volvió a conteo.') }
  const applyBulk = () => {
    const r = bulkReason.trim()
    if (!r) return
    setReasons(prev => { const next = { ...prev }; for (const row of summary) if (row.result !== 'CUADRA' && !next[lotKey(row)]?.trim()) next[lotKey(row)] = r; return next })
    setBulkReason('')
  }

  if (!camp) return <div className="p-12 text-center text-slate-500">{error || <><Loader2 className="mx-auto animate-spin"/>Cargando inventario…</>}</div>
  const state = CAMPAIGN_STATE[camp.status] || CAMPAIGN_STATE.ANULADA
  const open = ['EN_CONTEO', 'EN_REVISION'].includes(camp.status)
  const diffs = summary.filter(r => r.result !== 'CUADRA')
  const eligible = lines.filter(lpnEligible)
  // El primer bulto marcado define SKU, lote e ítem; «Marcar todos» marca los de ese grupo (o del primero agrupable)
  const anchor = lines.find(l => l.package_code === checked[0]) || eligible[0]
  const anchorGroup = anchor ? eligible.filter(l => lpnKey(l) === lpnKey(anchor)) : []
  const lpns = [...new Map(lines.filter(l => l.lpn_id && l.lpn_code).map(l => [l.lpn_id!, l.lpn_code!])).entries()]
  const counts = summary.reduce((a, r) => ({ ...a, [r.result]: (a[r.result] || 0) + 1 }), {} as Record<string, number>)

  return <div className="w-full space-y-4">
    <Link href="/almacen/inventario" className="inline-flex items-center gap-2 text-sm font-semibold text-blue-800 print:hidden"><ArrowLeft size={16}/>Inventario</Link>
    <header className="rounded-xl border border-slate-200 bg-white p-4 print:hidden">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-black text-[#002855]">{camp.code}</h1>
        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${state.style}`}>{state.label}</span>
        <span className="text-sm text-slate-600">{camp.bodega} · corte ERP {fmtDate(camp.erp_cut_at)}</span>
      </div>
      <p className="mt-1 text-sm text-slate-600">{camp.counted_lines} bultos contados · {camp.labeled} etiquetados · {camp.unidentified} no identificados · {camp.expected_lines} lotes en el ERP
        {open && <b className="ml-2 text-amber-800">{INVENTORY_TYPE[camp.tipo]?.label || camp.tipo}: {INVENTORY_TYPE[camp.tipo]?.blocks}{camp.tipo === 'CICLICO' ? ` SKU: ${camp.productos.join(', ')}.` : ''}</b>}</p>
      {camp.status === 'ANULADA'
        ? <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{camp.close_note || 'Anulada'} · {camp.closed_by_name || '—'} · {fmtDate(camp.closed_at)}. Una campaña anulada no genera cuadre ni ajustes.</p>
        : <nav className="mt-3 flex gap-2">
        {(['barrido', 'cuadre'] as const).map(t => <button key={t} type="button" onClick={() => setTab(t)} className={`${btn} ${tab === t ? 'bg-[#002855] text-white' : 'border border-slate-300'}`}>{t === 'barrido' ? 'Barrido' : `Cuadre${diffs.length ? ` · ${diffs.length} diferencias` : ''}`}</button>)}
      </nav>}
    </header>
    {error && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900 print:hidden">{error}
      {supersStock && isSupervisor && pick && <button type="button" onClick={e => void labelRotulo(e as unknown as FormEvent, true)} className="ml-3 rounded-md bg-rose-800 px-2 py-1 text-xs font-bold text-white">Confirmar como supervisión</button>}</p>}
    {message && <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 print:hidden">{message}</p>}

    {tab === 'barrido' && open && <div className="space-y-4 print:hidden">
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-3">
          {camp.zones.length > 0 && <label className="text-sm font-semibold">Zona<select value={zone} onChange={e => setZone(e.target.value)} className={field}><option value="">—</option>{camp.zones.map(z => <option key={z} value={z}>{z}</option>)}</select></label>}
          <form onSubmit={scan} className="flex min-w-64 flex-1 gap-2">
            <input ref={input} value={code} onChange={e => setCode(e.target.value)} autoFocus autoComplete="off" placeholder="Escanee la etiqueta del bulto…" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-3 text-base"/>
            <button disabled={busy || !code.trim()} className={`${btn} bg-[#002855] text-white`}>{busy ? <Loader2 size={17} className="animate-spin"/> : <ScanLine size={17}/>}Contar</button>
          </form>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="flex items-center gap-2 font-bold text-[#002855]"><Tag size={16}/>Bulto con rótulo (sin etiqueta)</h2>
        <form onSubmit={findExpected} className="mt-2 flex gap-2">
          <div className="relative flex-1"><Search size={16} className="absolute left-3 top-3 text-slate-400"/>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="OT, lote o producto del rótulo" className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"/></div>
          <button className={`${btn} border border-slate-300`}>Buscar</button>
        </form>
        {expected.length > 0 && !pick && <ul className="mt-2 max-h-64 divide-y overflow-y-auto rounded-lg border text-sm">{expected.map(x =>
          <li key={`${x.linea}|${x.item_code || ''}`}><button type="button" onClick={() => setPick(x)} className="flex w-full flex-wrap items-center gap-x-3 px-3 py-2 text-left hover:bg-blue-50">
            <b>OT {x.ot || '—'}</b><span>lote {x.lote_raw || x.lote || '—'}</span>
            <span className={`rounded px-1.5 py-0.5 text-xs font-bold ${x.item ? 'bg-blue-100 text-blue-900' : 'bg-slate-100 text-slate-500'}`} title={x.item_code || 'El lote no figura en la carga de contratos'}>Ítem {x.item || '—'}</span>
            <span className="font-semibold">{x.cod_producto}</span><span className="flex-1 truncate text-slate-600">{x.producto}</span>
            <span className="whitespace-nowrap text-xs text-slate-500">{x.stock == null ? 'Conteo ciego: el stock esperado se ve en la revisión' : <>{x.item ? `contrato ${fmtN(x.contract_qty)} · ` : ''}ERP {fmtN(x.stock)} · contado {fmtN(x.counted)} {x.unidad || ''}</>}</span>
          </button></li>)}</ul>}
        {pick && (() => {
          const total = Number(rot.qty) * Number(rot.bultos), ok = Number(rot.qty) > 0 && Number(rot.bultos) >= 1
          const kg = ok && pick.unit_weight_kg ? total * Number(pick.unit_weight_kg) : null
          return <form onSubmit={e => void labelRotulo(e)} className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3">
          <p className="text-sm"><b>OT {pick.ot || '—'} · lote {pick.lote_raw || pick.lote} · <span className="text-blue-900">Ítem {pick.item || '—'}</span> · {pick.cod_producto}</b> {pick.producto} <span className="text-slate-500">({pick.item_code ? `${pick.item_code}, contrato ${fmtN(pick.contract_qty)}; ` : ''}ERP {fmtN(pick.stock)}, contado {fmtN(pick.counted)} {pick.unidad || ''})</span>
            <button type="button" onClick={() => setPick(null)} className="ml-2 text-xs font-semibold text-blue-800 underline">Cambiar</button></p>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm font-semibold">Cantidad por bulto*<input required type="number" min="0.001" step="0.001" value={rot.qty} onChange={e => setRot({ ...rot, qty: e.target.value })} className={field}/></label>
            <label className="text-sm font-semibold">N° de bultos*<input required type="number" min="1" max="200" step="1" value={rot.bultos} onChange={e => setRot({ ...rot, bultos: e.target.value })} className={field}/></label>
            <label className="text-sm font-semibold">IPT del rótulo<input value={rot.doc} onChange={e => setRot({ ...rot, doc: e.target.value })} placeholder="Si figura" className={field}/></label>
          </div>
          <dl aria-label="Totales calculados" className="grid gap-2 rounded-lg border border-blue-200 bg-white p-3 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-slate-500">Cantidad total (automático)</dt><dd className="font-bold text-[#002855]">{ok ? `${fmtN(total)} ${pick.unidad || ''}` : '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">Peso unitario ERP</dt><dd className="font-bold text-[#002855]">{pick.unit_weight_kg ? `${fmtN(pick.unit_weight_kg)} kg · ${WEIGHT_SOURCE[pick.weight_source || 'STOCK_ERP']}` : 'Sin peso en el ERP'}</dd></div>
            <div><dt className="text-xs text-slate-500">Peso total (automático)</dt><dd className="font-bold text-[#002855]">{kg == null ? '—' : `${fmtN(kg)} kg`}</dd></div>
          </dl>
          <p className="text-xs text-slate-500">Se crean {ok ? Number(rot.bultos) : 'N'} bultos (n/N) de {rot.qty || '—'} {pick.unidad || ''} y se imprimen todas sus etiquetas. Con IPT, el sistema impide etiquetar dos veces el mismo bulto; sin IPT, asigna una secuencia por lote.</p>
          <button disabled={busy || !ok} className={`${btn} bg-[#002855] text-white`}><Printer size={16}/>Etiquetar e imprimir {ok ? `${Number(rot.bultos)} bulto(s)` : ''}</button>
        </form>})()}
      </section>

      {camp.status === 'EN_CONTEO' && <form onSubmit={unidentified} className="flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white p-4">
        <input value={unknown} onChange={e => setUnknown(e.target.value)} placeholder="Bulto que no se puede identificar: describa lo que dice el rótulo" className="min-w-64 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"/>
        <button disabled={busy || !unknown.trim()} className={`${btn} border border-slate-300`}>Registrar no identificado</button>
      </form>}

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <h2 className="font-bold text-[#002855]">Últimos bultos contados</h2>
          {eligible.length > 1 && <span className="ml-auto flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><input type="checkbox" className="h-4 w-4" aria-label="Marcar todos los bultos que se pueden agrupar"
              checked={anchorGroup.length > 1 && anchorGroup.every(l => checked.includes(l.package_code!))} disabled={anchorGroup.length < 2}
              onChange={e => setChecked(e.target.checked ? anchorGroup.map(l => l.package_code!) : [])}/>Marcar todos</label>
            <button type="button" disabled={busy || checked.length < 2} onClick={() => void consolidate()} title="Marque dos o más bultos con rótulo del mismo SKU, lote e ítem" className={`${btn} bg-[#002855] text-white`}><PackagePlus size={15}/>Consolidar en LPN ({checked.length})</button>
          </span>}
        </div>
        {lpns.length > 0 && <div className="flex flex-wrap gap-2 border-b bg-blue-50/60 px-3 py-2 text-xs">{lpns.map(([lpnId, code]) =>
          <span key={lpnId} className="inline-flex items-center gap-2 rounded-full bg-white px-2 py-1 font-semibold text-blue-900">LPN {code}
            <button type="button" disabled={busy} onClick={() => void reprintLpn(code)} className="underline">Imprimir</button>
            <button type="button" disabled={busy} onClick={() => undoLpn(lpnId, code)} className="inline-flex items-center gap-0.5 text-rose-700"><Undo2 size={12}/>Deshacer</button></span>)}</div>}
        {lines.length === 0 ? <p className="p-4 text-sm text-slate-500">Todavía no hay conteos.</p> : <div className="divide-y text-sm">{lines.map(l =>
          <div key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            {eligible.length > 1 && <input type="checkbox" className="h-4 w-4" aria-label={`Agrupar ${l.package_code || ''} en el LPN`} checked={!!l.package_code && checked.includes(l.package_code)}
              disabled={busy || !lpnEligible(l) || (!checked.includes(l.package_code!) && !!anchor && lpnKey(l) !== lpnKey(anchor))}
              title={lpnEligible(l) ? 'Incluir en el LPN (mismo SKU, lote e ítem que el primero marcado)' : 'Solo bultos con rótulo de este inventario y sin LPN'}
              onChange={e => setChecked(c => e.target.checked ? [...c, l.package_code!] : c.filter(x => x !== l.package_code))}/>}
            <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${l.origin === 'ROTULO' ? 'bg-blue-100 text-blue-900' : l.origin === 'ETIQUETA' ? 'bg-slate-100 text-slate-700' : 'bg-rose-100 text-rose-900'}`}>{l.origin === 'ROTULO' ? 'Etiquetado' : l.origin === 'ETIQUETA' ? 'Escaneado' : 'No identificado'}</span>
            <b className="font-mono">{l.package_code || '—'}</b>
            <span>{l.cod_producto} · lote {l.lote_key || '—'} · OT {l.ot || '—'}{l.package_code ? ` · Ítem ${itemOf(l.contract_code) || '—'}` : ''}</span>
            {l.lpn_code && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-bold text-blue-900">LPN {l.lpn_code}</span>}
            <span className="font-semibold">{fmtN(l.quantity)} {l.unit || ''}</span>
            {l.round > 1 && <span className="text-xs text-amber-800">reconteo {l.round}</span>}
            {l.other_bodega && <span className="text-xs text-amber-800">otra bodega</span>}
            {l.note && <span className="text-slate-600">{l.note}</span>}
            <span className="ml-auto text-xs text-slate-500">{l.zone ? `zona ${l.zone} · ` : ''}{l.counted_by_name} · {fmtDate(l.counted_at)}</span>
            {l.origin === 'ROTULO' && <button type="button" onClick={() => reprint(l)} className="text-xs font-semibold text-blue-800 underline">Reimprimir</button>}
            {(l.mine || isSupervisor) && <button type="button" onClick={() => voidLine(l)} className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700"><Undo2 size={12}/>Anular</button>}
          </div>)}</div>}
      </section>
    </div>}

    {tab === 'cuadre' && camp.status !== 'ANULADA' && <section className="space-y-3 print:hidden">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
        {(['CUADRA', 'FALTANTE', 'SOBRANTE', 'NO_EN_ERP'] as const).map(k => <span key={k} className={`rounded-full px-2 py-0.5 text-xs font-bold ${RESULT_STYLE[k]}`}>{k.replace('_', ' ')} {counts[k] || 0}</span>)}
        {isSupervisor && open && <span className="ml-auto flex flex-wrap gap-2">
          {camp.status === 'EN_CONTEO' && <button type="button" disabled={busy || camp.counted_lines === 0} title={camp.counted_lines === 0 ? 'Todavía no hay bultos contados' : ''} onClick={toReview} className={`${btn} border border-slate-300`}>Terminar conteo</button>}
          {camp.status === 'EN_REVISION' && <button type="button" disabled={busy} onClick={reopen} className={`${btn} border border-slate-300`}>Volver a conteo</button>}
          <button type="button" disabled={busy || selected.size === 0} onClick={recount} className={`${btn} border border-amber-400 text-amber-900`}>Recontar {selected.size || ''}</button>
          <button type="button" disabled={busy} onClick={close} className={`${btn} bg-emerald-700 text-white`}><CheckCircle2 size={16}/>Cerrar inventario</button>
          <button type="button" disabled={busy} onClick={cancel} className={`${btn} border border-rose-300 text-rose-800`}>Anular</button>
        </span>}
      </div>
      {isSupervisor && open && diffs.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <span className="text-slate-600">{diffs.filter(r => !reasons[lotKey(r)]?.trim()).length} de {diffs.length} diferencias sin motivo</span>
        <input value={bulkReason} onChange={e => setBulkReason(e.target.value)} placeholder="Motivo común para las diferencias sin motivo" className="min-w-64 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"/>
        <button type="button" disabled={!bulkReason.trim()} onClick={applyBulk} className={`${btn} border border-slate-300`}>Aplicar a todas</button>
      </div>}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="min-w-[820px] lg:min-w-0 w-full whitespace-nowrap text-left text-sm">
        <thead className="bg-slate-50 text-xs font-bold uppercase text-slate-600"><tr>
          {isSupervisor && open && <th className="px-3 py-2"/>}<th className="px-3 py-2">OT</th><th className="px-3 py-2">Lote</th><th className="px-3 py-2">Reconteo</th><th className="px-3 py-2">Código</th><th className="px-3 py-2">Producto</th>
          <th className="px-3 py-2 text-right">ERP</th><th className="px-3 py-2 text-right">Contado</th><th className="px-3 py-2 text-right">Bultos</th><th className="px-3 py-2 text-right">Diferencia</th><th className="px-3 py-2">Resultado</th>{open && isSupervisor && <th className="px-3 py-2">Motivo</th>}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">{summaryPager.pageRows.map(r => <tr key={lotKey(r)}>
          {isSupervisor && open && <td className="px-3 py-1.5">{r.result !== 'CUADRA' && <input type="checkbox" aria-label="Recontar" checked={selected.has(lotKey(r))} onChange={e => setSelected(s => { const n = new Set(s); if (e.target.checked) n.add(lotKey(r)); else n.delete(lotKey(r)); return n })}/>}</td>}
          <td className="px-3 py-1.5 font-semibold">{r.ot || '—'}</td>
          <td className="px-3 py-1.5">{r.lote_key || '—'}</td>
          <td className="px-3 py-1.5">{r.round > 1 ? <span className="font-semibold text-amber-800">{r.round}</span> : '—'}</td>
          <td className="px-3 py-1.5 font-bold">{r.cod_producto}</td><td className="px-3 py-1.5"><Cut max="max-w-80">{r.producto || '—'}</Cut></td>
          <td className="px-3 py-1.5 text-right">{r.expected == null ? '—' : fmtN(r.expected)}</td>
          <td className="px-3 py-1.5 text-right">{fmtN(r.counted)}</td><td className="px-3 py-1.5 text-right">{r.bultos}</td>
          <td className={`px-3 py-1.5 text-right font-semibold ${(r.diff ?? 0) < 0 ? 'text-rose-700' : (r.diff ?? 0) > 0 ? 'text-amber-800' : ''}`}>{r.diff == null ? '—' : fmtN(r.diff)}</td>
          <td className="px-3 py-1.5"><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${RESULT_STYLE[r.result]}`}>{r.result.replace('_', ' ')}</span></td>
          {open && isSupervisor && <td className="px-3 py-1.5">{r.result !== 'CUADRA' && <input value={reasons[lotKey(r)] || ''} onChange={e => setReasons({ ...reasons, [lotKey(r)]: e.target.value })} placeholder="Motivo" className="w-48 rounded border border-slate-300 px-2 py-1 text-xs"/>}</td>}
        </tr>)}</tbody>
      </table>
      {summary.length > 0 && <TablePagination total={summaryPager.total} page={summaryPager.page} pageSize={summaryPager.pageSize} onPageChange={summaryPager.setPage} onPageSizeChange={summaryPager.setPageSize} itemLabel="lotes" compact />}</div>
    </section>}


  </div>
}
