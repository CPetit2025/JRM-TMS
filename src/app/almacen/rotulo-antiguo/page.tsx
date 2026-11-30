'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Printer, Search, Tag } from 'lucide-react'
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

  const search = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setMessage(''); setSel(null)
    const { data, error: err } = await createClient().rpc('wh_old_label_search', { p_q: q })
    if (err) { setError(err.message); setRows(null); return }
    setRows((data as { rows: Row[] }).rows)
  }
  const pick = (r: Row) => { setSel(r); setError(''); setMessage(''); setForm({ item: r.items.length === 1 ? r.items[0].item : '', qty: '', bultos: '1', reason: '' }) }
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
      <form onSubmit={search} className="mt-3 flex gap-2">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="OT, lote o código (ej. 16543-S001)" aria-label="Buscar OT, lote o código" className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 px-3" />
        <button className="flex min-h-11 items-center gap-2 rounded-lg bg-[#002855] px-4 font-semibold text-white"><Search size={16} /> Buscar</button>
      </form>
      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {message && <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
    </section>

    {rows && <section className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500"><th className="p-2">Lote</th><th className="p-2">Código / producto</th><th className="p-2">Bodega</th>
          <th className="p-2 text-right">Stock ERP</th><th className="p-2 text-right">Ya etiquetado</th><th className="p-2 text-right">Sin etiqueta</th><th className="p-2" /></tr></thead>
        <tbody>{rows.map(r => <tr key={r.lote + r.cod_producto} className={`border-b border-slate-100 ${sel === r ? 'bg-blue-50' : ''}`}>
          <td className="p-2 font-semibold">{r.lote}</td><td className="p-2"><span className="font-mono text-xs text-slate-500">{r.cod_producto}</span><p>{r.producto}</p></td>
          <td className="p-2 text-xs">{r.bodegas}</td><td className="p-2 text-right">{n(r.stock_erp)} {r.unidad ?? ''}</td><td className="p-2 text-right">{n(r.etiquetado)}</td>
          <td className={`p-2 text-right font-bold ${r.saldo > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>{n(r.saldo)}</td>
          <td className="p-2 text-right"><button type="button" onClick={() => pick(r)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-[#002855]">Etiquetar</button></td>
        </tr>)}{!rows.length && <tr><td colSpan={7} className="p-4 text-slate-500">El ERP no tiene stock en el APT para esa búsqueda.</td></tr>}</tbody>
      </table>
    </section>}

    {sel && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">Lote {sel.lote} · {sel.cod_producto}</p><p className="font-semibold text-slate-800">{sel.producto}</p>
      <p className="mt-1 text-sm">Saldo sin etiqueta: <b>{n(sel.saldo)} {sel.unidad ?? ''}</b> (ERP {n(sel.stock_erp)} − etiquetado {n(sel.etiquetado)})</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-4">
        {sel.items.length > 1 && <label className="text-xs font-semibold text-slate-600 sm:col-span-4">Ítem del contrato
          <select value={form.item} onChange={e => setForm({ ...form, item: e.target.value })} className="mt-1 block min-h-10 w-full rounded-lg border border-slate-300 px-2 text-sm">
            <option value="">Elija el ítem</option>{sel.items.map(i => <option key={i.item} value={i.item}>{i.item} · pendiente {n(i.pendiente)}</option>)}</select></label>}
        <label className="text-xs font-semibold text-slate-600">Cantidad por bulto<input type="number" min={0} step="any" value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} className="mt-1 block min-h-10 w-full rounded-lg border border-slate-300 px-2 text-right text-base" /></label>
        <label className="text-xs font-semibold text-slate-600">Número de bultos<input type="number" min={1} max={200} step={1} value={form.bultos} onChange={e => setForm({ ...form, bultos: e.target.value })} className="mt-1 block min-h-10 w-full rounded-lg border border-slate-300 px-2 text-right text-base" /></label>
        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Motivo / texto del rótulo antiguo<input value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} maxLength={200} placeholder="Ej.: rótulo de papel OT 16543, sin código" className="mt-1 block min-h-10 w-full rounded-lg border border-slate-300 px-2 text-sm" /></label>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className={`text-sm ${total > sel.saldo ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>Total a etiquetar: {n(total)} {sel.unidad ?? ''}{total > sel.saldo ? ' · supera el saldo del ERP (requiere supervisión)' : ''}</p>
        <div className="flex gap-2"><button type="button" onClick={() => setSel(null)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Cancelar</button>
          <button type="button" disabled={busy} onClick={() => void generate()} className="flex items-center gap-2 rounded-lg bg-[#002855] px-4 py-2 font-semibold text-white disabled:opacity-50"><Printer size={16} /> {busy ? 'Generando…' : 'Generar e imprimir'}</button></div>
      </div>
    </section>}
  </div>
}
