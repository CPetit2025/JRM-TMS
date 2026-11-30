'use client'

import { useRef, useState } from 'react'
import { Merge, Printer, ScanLine, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { usePermissions } from '@/hooks/usePermissions'
import { useLabelFormat } from '@/lib/warehouse/label-format'
import { loadPackageLabels } from '@/lib/warehouse/load-package-label'
import { printPackageLabels, validatePackageLabelPrint } from '@/components/warehouse/print-package-labels'

// Consolidar paquetes del mismo ítem antes del picking: se escanean los bultos, el sistema valida y suma; el asistente
// usa todo o una parte y se imprimen la etiqueta nueva y, si queda, la del saldo. El servidor vuelve a validar todo.
type Pkg = { package_code: string; status: string; source_contract_code: string | null; source_product_code: string; description: string
  quantity: number; unit: string | null; weight_kg: number | null; lpn_id: string | null; hold_status: string | null; count_hold: boolean }
type Result = { paquete: string; saldo: string | null; total: number; usado: number; origen: string[] }

const n = (v: number) => Number(v).toLocaleString('es-PE', { maximumFractionDigits: 3 })

function problem(p: Pkg, first?: Pkg) {
  if (p.status !== 'AVAILABLE') return `no está disponible (${p.status})`
  if (p.lpn_id) return 'está en un LPN; retírelo primero'
  if (p.hold_status) return `está en ${p.hold_status.toLowerCase()}`
  if (p.count_hold) return 'está en un conteo en curso'
  if (!first) return null
  if ((p.source_contract_code ?? '') !== (first.source_contract_code ?? '')) return `es de otro ítem (${p.source_contract_code ?? 'sin ítem'})`
  if (p.source_product_code !== first.source_product_code) return `es de otro código (${p.source_product_code})`
  if ((p.unit ?? '') !== (first.unit ?? '')) return `está en otra unidad (${p.unit ?? '—'})`
  return null
}

export default function ConsolidarPaquetesPage() {
  const { hasAccess } = usePermissions()
  const labelFormat = useLabelFormat('PAQUETE')
  const [code, setCode] = useState('')
  const [pkgs, setPkgs] = useState<Pkg[]>([])
  const [useQty, setUseQty] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<Result | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const total = pkgs.reduce((s, p) => s + Number(p.quantity), 0)
  const qty = useQty === '' ? total : Number(useQty)
  const saldo = Math.round((total - qty) * 1000) / 1000
  const allowed = hasAccess('almacen-picking') || hasAccess('almacen-supervisor')

  const scan = async (raw: string) => {
    const c = raw.trim().toUpperCase()
    setCode(''); setError(''); setDone(null)
    if (!c) return
    if (pkgs.some(p => p.package_code.toUpperCase() === c)) { setError(`${c} ya fue leído`); return }
    const { data, error: e } = await createClient().from('wh_packages')
      .select('package_code,status,source_contract_code,source_product_code,description,quantity,unit,weight_kg,lpn_id,hold_status,count_hold')
      .ilike('package_code', c).maybeSingle()
    if (e) { setError(e.message); return }
    if (!data) { setError(`No existe el paquete ${c}`); return }
    const why = problem(data as Pkg, pkgs[0])
    if (why) { setError(`${data.package_code} ${why}`); return }
    setPkgs(cur => [...cur, data as Pkg]); setUseQty('')
    input.current?.focus()
  }

  const consolidate = async () => {
    if (busy || pkgs.length < 2) return
    if (!(qty > 0) || qty > total) { setError(`La cantidad a usar debe ser mayor que 0 y no superar ${n(total)}`); return }
    try { validatePackageLabelPrint(labelFormat) } catch (e) { setError(e instanceof Error ? e.message : String(e)); return }
    setBusy(true); setError('')
    const db = createClient()
    const { data, error: e } = await db.rpc('wh_package_consolidate', { p_codes: pkgs.map(p => p.package_code), p_use_qty: qty, p_client_event_id: crypto.randomUUID() })
    if (e) { setError(e.message); setBusy(false); return }
    const r = data as Result
    setDone(r); setPkgs([]); setUseQty('')
    try {
      const codes = [r.paquete, r.saldo].filter(Boolean) as string[]
      const { error: pe } = await db.rpc('wh_print_labels', { p_package_codes: codes })
      if (pe) throw pe
      await printPackageLabels(await loadPackageLabels(db, codes), labelFormat)
    } catch (err) {
      setError(`Consolidado, pero no se pudo imprimir: ${err instanceof Error ? err.message : String(err)}. Reimprima desde el paquete.`)
    } finally { setBusy(false); input.current?.focus() }
  }

  if (!allowed) return <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">Necesita permiso de picking o supervisor para consolidar paquetes.</p>
  const first = pkgs[0]
  return <div className="space-y-4">
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h1 className="flex items-center gap-2 text-lg font-black text-[#002855]"><Merge size={20} /> Consolidar paquetes</h1>
      <p className="mt-1 text-sm text-slate-500">Escanee bultos del mismo ítem (OT, código y unidad). Se genera un bulto nuevo por lo que usará y otro por el saldo; los originales quedan anulados.</p>
      <form onSubmit={e => { e.preventDefault(); void scan(code) }} className="mt-3 flex flex-wrap gap-2">
        <label className="flex min-h-11 flex-1 items-center gap-2 rounded-lg border border-slate-300 px-3"><ScanLine size={18} className="text-slate-400" />
          <input ref={input} autoFocus value={code} onChange={e => setCode(e.target.value)} placeholder="Escanee o escriba el código del paquete" className="w-full outline-none" aria-label="Código del paquete" /></label>
        <button type="submit" className="min-h-11 rounded-lg bg-[#002855] px-4 font-semibold text-white">Agregar</button>
      </form>
      {error && <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {done && <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
        {done.origen.length} paquetes ({n(done.total)}) consolidados en <b>{done.paquete}</b> por {n(done.usado)}{done.saldo && <> y saldo <b>{done.saldo}</b> por {n(done.total - done.usado)}</>}. Etiquetas enviadas a imprimir.</p>}
    </section>

    {first && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><p className="text-xs text-slate-500">Ítem {first.source_contract_code ?? '—'} · {first.source_product_code}</p><p className="font-semibold text-slate-800">{first.description}</p></div>
        <button type="button" onClick={() => { setPkgs([]); setUseQty(''); setError('') }} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600">Vaciar lectura</button>
      </div>
      <table className="mt-3 w-full text-sm">
        <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-500"><th className="p-2">Paquete</th><th className="p-2 text-right">Cantidad</th><th className="p-2 text-right">Peso kg</th><th className="p-2" /></tr></thead>
        <tbody>{pkgs.map(p => <tr key={p.package_code} className="border-b border-slate-100">
          <td className="p-2 font-mono font-semibold text-[#002855]">{p.package_code}</td><td className="p-2 text-right">{n(p.quantity)} {p.unit ?? ''}</td>
          <td className="p-2 text-right">{p.weight_kg == null ? '—' : n(p.weight_kg)}</td>
          <td className="p-2 text-right"><button type="button" onClick={() => setPkgs(cur => cur.filter(x => x !== p))} aria-label={`Quitar ${p.package_code}`} className="text-slate-400 hover:text-rose-600"><Trash2 size={16} /></button></td>
        </tr>)}</tbody>
        <tfoot><tr className="font-bold"><td className="p-2">Total ({pkgs.length})</td><td className="p-2 text-right">{n(total)} {first.unit ?? ''}</td><td className="p-2 text-right">{n(pkgs.reduce((s, p) => s + Number(p.weight_kg ?? 0), 0))}</td><td /></tr></tfoot>
      </table>
      <div className="mt-4 flex flex-wrap items-end gap-3 rounded-lg bg-slate-50 p-3">
        <label className="text-xs font-semibold text-slate-600">Cantidad a usar
          <input type="number" min={0} max={total} step="any" value={useQty} placeholder={String(total)} onChange={e => setUseQty(e.target.value)} className="mt-1 block min-h-10 w-36 rounded-lg border border-slate-300 px-2 text-right text-base" /></label>
        <p className="text-sm text-slate-600">{saldo > 0 ? <>Se imprimen <b>2 etiquetas</b>: {n(qty)} y saldo <b>{n(saldo)}</b></> : <>Se imprime <b>1 etiqueta</b> por {n(total)}</>}</p>
        <button type="button" disabled={busy || pkgs.length < 2} onClick={() => void consolidate()} className="ml-auto flex min-h-11 items-center gap-2 rounded-lg bg-[#002855] px-4 font-semibold text-white disabled:opacity-50">
          <Printer size={18} /> {busy ? 'Consolidando…' : 'Consolidar e imprimir'}</button>
      </div>
      {pkgs.length < 2 && <p className="mt-2 text-xs text-slate-500">Escanee al menos dos paquetes.</p>}
    </section>}
  </div>
}
