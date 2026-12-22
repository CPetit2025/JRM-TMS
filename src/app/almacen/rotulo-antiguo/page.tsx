'use client'

import { useMemo, useState } from 'react'
import { Cut } from '@/components/ui/cut'
import Link from 'next/link'
import { ArrowDown, ArrowUp, ArrowUpDown, Printer, Search, SlidersHorizontal, Tag } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { usePermissions } from '@/hooks/usePermissions'
import { useLabelFormat } from '@/lib/warehouse/label-format'
import { loadPackageLabels } from '@/lib/warehouse/load-package-label'
import { printPackageLabels, validatePackageLabelPrint } from '@/components/warehouse/print-package-labels'

// Rótulo antiguo: bulto físico sin etiqueta WMS. Se busca su stock en el ERP y solo se etiqueta el saldo sin etiqueta
// (stock ERP − ya etiquetado en el WMS); superarlo lo confirma supervisión. El servidor valida todo.
type Row = { lote: string; cod_producto: string; producto: string | null; unidad: string | null; ot: string | null; bodegas: string
  stock_erp: number; etiquetado: number; saldo: number; items: { item: string; pendiente: number }[] }

const n = (v: number) => Number(v).toLocaleString('es-PE', { maximumFractionDigits: 3 })
type SortKey = 'lote' | 'cod_producto' | 'producto' | 'bodegas' | 'stock_erp' | 'etiquetado' | 'saldo'
const COLS: [SortKey, string, boolean][] = [['lote', 'Lote', false], ['cod_producto', 'Código', false], ['producto', 'Producto', false], ['bodegas', 'Bodega', false],
  ['stock_erp', 'Stock ERP', true], ['etiquetado', 'Ya etiquetado', true], ['saldo', 'Sin etiqueta', true]]

export default function RotuloAntiguoPage() {
  const { hasAccess } = usePermissions()
  const labelFormat = useLabelFormat('PAQUETE')
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [sel, setSel] = useState<Row | null>(null)
  const [form, setForm] = useState({ item: '', qty: '', bultos: '1', reason: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const allowed = ['almacen-picking', 'almacen-etiquetado', 'almacen-supervisor'].some(hasAccess)
  // Filtro avanzado y orden sobre los resultados (en el navegador: la búsqueda trae como máximo 60 filas)
  const [showFilters, setShowFilters] = useState(false)
  const [f, setF] = useState({ text: '', bodega: '', soloSaldo: false, unidad: '' })
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'saldo', dir: -1 })
  const bodegas = useMemo(() => [...new Set((rows ?? []).flatMap(r => r.bodegas.split(', ')))].sort(), [rows])
  const unidades = useMemo(() => [...new Set((rows ?? []).map(r => r.unidad ?? '').filter(Boolean))].sort(), [rows])
  const view = useMemo(() => {
    const t = f.text.trim().toLowerCase()
    return (rows ?? []).filter(r => (!t || `${r.lote} ${r.cod_producto} ${r.producto ?? ''} ${r.ot ?? ''} ${r.items.map(i => i.item).join(' ')}`.toLowerCase().includes(t))
      && (!f.bodega || r.bodegas.split(', ').includes(f.bodega)) && (!f.unidad || r.unidad === f.unidad) && (!f.soloSaldo || r.saldo > 0))
      .sort((a, b) => { const x = a[sort.key] ?? '', y = b[sort.key] ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es', { numeric: true })) * sort.dir })
  }, [rows, f, sort])
  const sortBy = (key: SortKey) => setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : (key === 'lote' || key === 'cod_producto' || key === 'producto' || key === 'bodegas' ? 1 : -1) }))
  const activeFilters = [f.text, f.bodega, f.unidad, f.soloSaldo].filter(Boolean).length

  const search = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setMessage(''); setSel(null)
    const { data, error: err } = await createClient().rpc('wh_old_label_search', { p_q: q })
    if (err) { setError(err.message); setRows(null); return }
    setRows((data as { rows: Row[] }).rows)
  }
  const pick = (r: Row) => {
    setSel(r); setError(''); setMessage(''); setForm({ item: r.items.length === 1 ? r.items[0].item : '', qty: '', bultos: '1', reason: '' })
    // En celular el formulario queda arriba de la lista: se lleva la vista hasta él
    requestAnimationFrame(() => document.getElementById('rotulo-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }
  const total = Number(form.qty || 0) * Number(form.bultos || 0)

  const generate = async (confirmOver = false) => {
    if (!sel || busy) return
    if (sel.items.length > 1 && !form.item) { setError('Elija el ítem del contrato'); return }
    if (!(Number(form.qty) > 0) || !(Number(form.bultos) >= 1)) { setError('Indique la cantidad por bulto y el número de bultos'); return }
    if (form.reason.trim().length < 5) { setError('Indique el motivo: qué dice el rótulo antiguo o por qué no tiene etiqueta'); return }
    try { validatePackageLabelPrint(labelFormat) } catch (e) { setError(e instanceof Error ? e.message : String(e)); return }
    setBusy(true); setError('')
    const db = createClient()
    const { data, error: err } = await db.rpc('wh_label_old_rotulo', { p_lote: sel.lote, p_cod_producto: sel.cod_producto, p_item: form.item || null,
      p_qty_per_bulto: Number(form.qty), p_bultos: Number(form.bultos), p_reason: form.reason.trim(), p_confirm_over: confirmOver })
    if (err) {
      setBusy(false)
      if (err.message.includes('SUPERA_STOCK') && hasAccess('almacen-supervisor') && window.confirm(`${err.message.replace('SUPERA_STOCK: ', '')}\n\n¿Confirma como supervisión etiquetar de todas formas?`)) return generate(true)
      setError(err.message.replace('SUPERA_STOCK: ', '')); return
    }
    const r = data as { codes: string[]; item: string | null; saldo_restante: number }
    try {
      await printPackageLabels(await loadPackageLabels(db, r.codes), labelFormat)
      setMessage(`Etiquetas generadas: ${r.codes.join(', ')}${r.item ? ` (ítem ${r.item})` : ''}. Saldo sin etiqueta: ${n(r.saldo_restante)}.`)
    } catch (e) {
      setError(`Etiquetas creadas (${r.codes.join(', ')}), pero no se pudo imprimir: ${e instanceof Error ? e.message : String(e)}. Reimprima desde el paquete.`)
    }
    setSel(null); setRows(null); setBusy(false)
  }

  if (!allowed) return <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">Necesita permiso de picking, recepción o supervisión.</p>
  return <div className="space-y-4">
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h1 className="flex items-center gap-2 text-lg font-black text-[#002855]"><Tag size={20} /> Etiquetar rótulo antiguo</h1>
      <p className="mt-1 text-sm text-slate-500">Para bultos con rótulo antiguo sin código de barras ni QR. Busque la OT, el lote o el código del producto: solo se puede etiquetar el saldo del ERP que aún no tiene etiqueta. Luego puede <Link href="/almacen/consolidar" className="font-semibold text-[#002855] underline">consolidarlo</Link>.</p>
      <form onSubmit={search} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="OT, lote o código (ej. 16543-S001)" aria-label="Buscar OT, lote o código" className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 px-3 text-base" />
        <button className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#002855] px-4 font-semibold text-white"><Search size={16} /> Buscar</button>
      </form>
      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {message && <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
    </section>

    {sel && <section id="rotulo-form" className="scroll-mt-4 rounded-xl border-2 border-[#002855] bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">Lote {sel.lote} · {sel.cod_producto}</p><p className="font-semibold text-slate-800">{sel.producto}</p>
      <p className="mt-1 text-sm">Saldo sin etiqueta: <b>{n(sel.saldo)} {sel.unidad ?? ''}</b> (ERP {n(sel.stock_erp)} − etiquetado {n(sel.etiquetado)})</p>
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {sel.items.length > 1 && <label className="col-span-2 text-xs font-semibold text-slate-600 lg:col-span-4">Ítem del contrato
          <select value={form.item} onChange={e => setForm({ ...form, item: e.target.value })} className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-2 text-base">
            <option value="">Elija el ítem</option>{sel.items.map(i => <option key={i.item} value={i.item}>{i.item} · pendiente {n(i.pendiente)}</option>)}</select></label>}
        <label className="text-xs font-semibold text-slate-600">Cantidad por bulto<input type="number" inputMode="decimal" min={0} step="any" value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-2 text-right text-base" /></label>
        <label className="text-xs font-semibold text-slate-600">Número de bultos<input type="number" inputMode="numeric" min={1} max={200} step={1} value={form.bultos} onChange={e => setForm({ ...form, bultos: e.target.value })} className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-2 text-right text-base" /></label>
        <label className="col-span-2 text-xs font-semibold text-slate-600">Motivo / texto del rótulo antiguo<input value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} maxLength={200} placeholder="Ej.: rótulo de papel OT 16543, sin código" className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-2 text-base" /></label>
      </div>
      <p className={`mt-3 text-sm ${total > sel.saldo ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>Total a etiquetar: {n(total)} {sel.unidad ?? ''}{total > sel.saldo ? ' · supera el saldo del ERP (requiere supervisión)' : ''}</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
        <button type="button" onClick={() => setSel(null)} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold">Cancelar</button>
        <button type="button" disabled={busy} onClick={() => void generate()} className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#002855] px-4 font-semibold text-white disabled:opacity-50"><Printer size={16} /> {busy ? 'Generando…' : 'Generar e imprimir'}</button>
      </div>
    </section>}

    {rows && <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3">
        <input value={f.text} onChange={e => setF({ ...f, text: e.target.value })} placeholder="Buscar en la tabla: lote, código, producto o ítem" aria-label="Buscar en la tabla" className="min-h-11 min-w-0 flex-1 basis-56 rounded-lg border border-slate-300 px-3 text-base" />
        <button type="button" aria-expanded={showFilters} onClick={() => setShowFilters(v => !v)} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-[#002855]"><SlidersHorizontal size={16} /> Filtro avanzado{activeFilters ? ` (${activeFilters})` : ''}</button>
        <label className="md:hidden">
          <span className="sr-only">Ordenar por</span>
          <select value={`${sort.key}:${sort.dir}`} onChange={e => { const [key, dir] = e.target.value.split(':'); setSort({ key: key as SortKey, dir: Number(dir) as 1 | -1 }) }} className="min-h-11 rounded-lg border border-slate-300 px-2 text-sm">
            {COLS.flatMap(([key, label, num]) => [[`${key}:${num ? -1 : 1}`, `${label} ${num ? '↓ mayor' : 'A→Z'}`], [`${key}:${num ? 1 : -1}`, `${label} ${num ? '↑ menor' : 'Z→A'}`]]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
      </div>
      {showFilters && <div className="grid grid-cols-1 gap-3 border-b border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
        <label className="text-xs font-semibold text-slate-600">Bodega<select value={f.bodega} onChange={e => setF({ ...f, bodega: e.target.value })} className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-2 text-base"><option value="">Todas</option>{bodegas.map(b => <option key={b}>{b}</option>)}</select></label>
        <label className="text-xs font-semibold text-slate-600">Unidad<select value={f.unidad} onChange={e => setF({ ...f, unidad: e.target.value })} className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-2 text-base"><option value="">Todas</option>{unidades.map(u => <option key={u}>{u}</option>)}</select></label>
        <div className="flex items-end gap-3">
          <label className="flex min-h-11 flex-1 items-center gap-2 text-sm font-semibold text-slate-700"><input type="checkbox" checked={f.soloSaldo} onChange={e => setF({ ...f, soloSaldo: e.target.checked })} className="h-5 w-5" /> Solo con saldo sin etiqueta</label>
          <button type="button" onClick={() => setF({ text: '', bodega: '', soloSaldo: false, unidad: '' })} className="min-h-11 text-sm font-semibold text-[#002855] underline">Limpiar</button>
        </div>
      </div>}
      <p className="px-3 pt-2 text-xs text-slate-500">{view.length} de {rows.length} productos{rows.length >= 60 ? ' · la búsqueda muestra hasta 60: precise el lote o el código' : ''}</p>

      {/* Tablet horizontal y escritorio: tabla con orden por columna */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full whitespace-nowrap text-sm">
          <thead><tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
            {COLS.map(([key, label, num]) => <th key={key} className={`p-2 ${num ? 'text-right' : ''}`} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
              <button type="button" onClick={() => sortBy(key)} className={`inline-flex items-center gap-1 font-semibold hover:text-[#002855] ${sort.key === key ? 'text-[#002855]' : ''}`}>
                {label}{sort.key === key ? (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={12} className="opacity-40" />}</button></th>)}
            <th className="p-2" /></tr></thead>
          <tbody>{view.map(r => <tr key={r.lote + r.cod_producto} className={`border-b border-slate-100 hover:bg-slate-50 ${sel === r ? 'bg-blue-50' : ''}`}>
            <td className="p-2 font-semibold">{r.lote}</td><td className="p-2 font-mono text-xs text-slate-500">{r.cod_producto}</td><td className="p-2"><Cut max="max-w-96">{r.producto || '—'}</Cut></td>
            <td className="p-2 text-xs"><Cut max="max-w-48">{r.bodegas}</Cut></td><td className="p-2 text-right">{n(r.stock_erp)} {r.unidad ?? ''}</td><td className="p-2 text-right">{n(r.etiquetado)}</td>
            <td className={`p-2 text-right font-bold ${r.saldo > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>{n(r.saldo)}</td>
            <td className="p-2 text-right"><button type="button" onClick={() => pick(r)} className="min-h-9 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-[#002855]">Etiquetar</button></td>
          </tr>)}</tbody>
        </table>
      </div>

      {/* Celular y tablet vertical: una tarjeta por producto */}
      <ul className="divide-y divide-slate-100 md:hidden">{view.map(r => <li key={r.lote + r.cod_producto} className={`p-3 ${sel === r ? 'bg-blue-50' : ''}`}>
        <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="text-xs text-slate-500"><b className="text-slate-700">{r.lote}</b> · <span className="font-mono">{r.cod_producto}</span></p><p className="text-sm font-semibold text-slate-800">{r.producto}</p><p className="text-xs text-slate-500">{r.bodegas}</p></div>
          <p className={`shrink-0 text-right text-lg font-black ${r.saldo > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>{n(r.saldo)}<span className="block text-[10px] font-semibold uppercase text-slate-500">sin etiqueta</span></p></div>
        <div className="mt-2 flex items-center justify-between gap-2"><p className="text-xs text-slate-600">ERP {n(r.stock_erp)} {r.unidad ?? ''} · etiquetado {n(r.etiquetado)}</p>
          <button type="button" onClick={() => pick(r)} className="min-h-11 shrink-0 rounded-lg bg-[#002855] px-4 text-sm font-semibold text-white">Etiquetar</button></div>
      </li>)}</ul>
      {!view.length && <p className="p-4 text-sm text-slate-500">{rows.length ? 'Ningún producto coincide con el filtro.' : 'El ERP no tiene stock en el APT para esa búsqueda.'}</p>}
    </section>}
  </div>
}
