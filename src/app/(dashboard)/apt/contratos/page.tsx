'use client'

import { useMemo, useState } from 'react'
import { Cut } from '@/components/ui/cut'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, ArrowLeft, Download, Search } from 'lucide-react'
import { ChartCard, EmptyState, ErrorBlock, InlineBar, KpiCard, LoadingBlock } from '@/components/apt/ui'
import { DiasPill, Table, td, tdNum, th } from '@/components/inventario/parts'
import { ALMACENES, ALMACEN_LABEL, AlmacenTag } from '@/components/inventario/ambito'
import { StockLotesModal } from '@/components/inventario/StockLotesModal'
import { PesosOtModal } from '@/components/inventario/PesosOtModal'
import { SincProponer, type SincOt } from '@/components/inventario/SincProponer'
import { useInvQuery } from '@/components/inventario/useInvQuery'
import { Kardex } from '@/components/inventario/Kardex'
import { AvanceContrato } from '@/components/inventario/AvanceContrato'
import { invApi } from '@/lib/inventario/api'
import { fmtN, fmtN1, fmtPeso, fmtQty } from '@/lib/inventario/format'
import type { AptAlmacen, InvContrato, InvContratoFila, InvContratoProductoFila } from '@/lib/inventario/types'
import { fmtDate } from '@/lib/apt/format'
import { exportAptXlsx } from '@/lib/apt/export'
import { descargarReporteCorporativo, type ColumnaReporte, type ValorCelda } from '@/lib/excel/reporte-corporativo'
import { motivosSincerar } from '@/lib/inventario/avance-contrato'
import { MultiSelect } from '@/components/apt/AptFilterBar'
import { SortTh } from '@/components/apt/PphShared'

// Contratos / OT en el APT (647 · 540 · ST): la lista de OT con avance, saldo y cumplimiento, y la ficha de una OT con
// sus IDs (producto + glosa): ingresado, despachado, stock por almacén, último ingreso y última salida.
export default function ContratosPage() {
  const sp = useSearchParams()
  const router = useRouter()
  const ot = sp.get('ot')?.trim() ?? ''
  const [draft, setDraft] = useState(ot)
  const open = (q: string) => router.push(q.trim() ? `/apt/contratos?ot=${encodeURIComponent(q.trim())}` : '/apt/contratos')
  return (
    <div className="space-y-4">
      <form onSubmit={e => { e.preventDefault(); open(draft) }} className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <label className="min-w-64 flex-1 text-xs font-semibold text-slate-600">Buscar contrato u OT
          <span className="mt-1 flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-2"><Search className="h-4 w-4 text-slate-400" />
            <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="Ej. 16339 o 16339-S005" inputMode="search" className="w-full text-sm outline-none" /></span>
        </label>
        <button type="submit" className="min-h-10 rounded-lg bg-[#1F1D1B] px-4 text-sm font-semibold text-white">Ver ficha</button>
        {ot && <button type="button" onClick={() => { setDraft(''); open('') }} className="flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-[#1F1D1B]"><ArrowLeft className="h-4 w-4" /> Todas las OT</button>}
        <p className="max-w-md text-xs text-slate-500">La OT reúne su lote madre y sus subcontratos (16339, 16339-S001…) en los almacenes 647, 540 y ST.</p>
      </form>
      {ot ? <Ficha q={ot} onOpen={q => { setDraft(q); open(q) }} /> : <Lista onOpen={q => { setDraft(q); open(q) }} />}
    </div>
  )
}

type Estado = '' | 'stock' | 'curso' | 'cerradas' | 'sincerar'
// Por OT, o la misma fila desglosada por OT + producto (código y glosa)
type Fila = InvContratoFila | InvContratoProductoFila
const esProducto = (c: Fila): c is InvContratoProductoFila => 'producto' in c
const TEXTO = ['ot', 'cliente', 'producto', 'glosa']
const cmpTxt = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true })
const KG = { '647': 'stock_647_kg', '540': 'stock_540_kg', ST: 'stock_st_kg' } as const
const ESTADO_LABEL: Record<Estado, string> = { stock: 'Con stock en el APT', curso: 'En curso', cerradas: 'Sin stock', sincerar: 'Candidatos a sincerar', '': 'Todas' }
const NOTA_CONTRATOS = 'Contratado = Cant_Contrato × peso unitario del Actualizable Despacho (última carga de contratos del ERP). Por fabricar = contratado − ingresado al APT. Avance = kg despachados / kg ingresados al APT (sin contar dos veces el traspaso 647 → ST de la misma OT). Días en stock: desde el ingreso más antiguo que aún tiene saldo.'
const QTY = { '647': 'stock_647_qty', '540': 'stock_540_qty', ST: 'stock_st_qty' } as const

function Lista({ onOpen }: { onOpen: (q: string) => void }) {
  const q = useInvQuery('contratos', () => invApi.contratos())
  const [filtro, setFiltro] = useState('')
  const [estado, setEstado] = useState<Estado>('stock')
  const [sort, setSort] = useState({ k: 'stock_kg', desc: true })
  const [selOt, setSelOt] = useState<string[]>([])
  const [selCli, setSelCli] = useState<string[]>([])
  // Bodegas elegidas: el stock, el estado, el orden, los KPIs y el Excel cuentan solo esas
  const [alms, setAlms] = useState<string[]>([])
  const [lotesDe, setLotesDe] = useState<{ ot: string; producto?: string } | null>(null)
  // Ítems del contrato sin peso de una OT: se registran sus pesos sin salir de la lista
  const [pesosDe, setPesosDe] = useState<{ ot: string; cliente: string | null } | null>(null)
  // Sinceramiento en bloque (vista Por OT): OT elegidas con todo su stock del APT
  const sinc = useInvQuery('sinc', () => invApi.sinc())
  const [selSinc, setSelSinc] = useState<Set<string>>(new Set())
  const [bloque, setBloque] = useState(false)
  const autoriza = !!sinc.data?.puede_autorizar
  // Clave de selección: la OT (vista por OT) o OT|producto (vista por producto)
  const kSel = (c: Fila) => esProducto(c) ? `${c.ot}|${c.producto}` : c.ot
  const elegir = (ot: string) => setSelSinc(s => { const n = new Set(s); if (n.has(ot)) n.delete(ot); else n.add(ot); return n })
  const sk = useMemo(() => (c: Fila) => alms.length ? alms.reduce((t, a) => t + c[KG[a as AptAlmacen]], 0) : c.stock_kg, [alms])
  // Stock en unidades (vista por producto): las piezas de pocos gramos redondean a «0 kg» y las sin peso no tienen kg
  const su = useMemo(() => (c: Fila) => !esProducto(c) ? 0 : alms.length && c.stock_647_qty !== undefined
    ? alms.reduce((t, a) => t + (c[QTY[a as AptAlmacen]] ?? 0), 0) : c.stock_qty, [alms])
  const hay = useMemo(() => (c: Fila) => sk(c) > 0 || su(c) > 0, [sk, su])
  const ver1 = (a: AptAlmacen) => !alms.length || alms.includes(a)
  // Cant_Contrato del ERP (vista por OT): lo contratado y lo que falta fabricar (contratado − ingresado al APT)
  const ct = useInvQuery('contratado', () => invApi.contratado())
  const ctDe = useMemo(() => { const m = new Map((ct.data?.ots ?? []).map(o => [o.ot, o])); return (c: Fila) => esProducto(c) ? undefined : m.get(c.ot) }, [ct.data])
  const ctKg = useMemo(() => (c: Fila) => ctDe(c)?.kg || null, [ctDe])
  const pf = useMemo(() => (c: Fila) => { const k = ctKg(c); return k === null ? null : Math.max(k - c.ingresado_kg, 0) }, [ctKg])
  const pct = (kg: number, c: Fila) => { const k = ctKg(c); return <td className={`${tdNum} text-slate-500`} title="Porcentaje del contrato">{k ? `${fmtN(Math.min(kg / k * 100, 999))} %` : '—'}</td> }
  // Columna nueva: texto de A a Z, números de mayor a menor; misma columna: invierte
  const onSort = (k: string) => setSort(s => ({ k, desc: s.k === k ? !s.desc : !TEXTO.includes(k) }))
  const opts = useMemo(() => {
    const cs = q.data?.contratos ?? []
    return { ots: cs.map(c => c.ot).sort(cmpTxt), clientes: [...new Set(cs.map(c => c.cliente ?? '').filter(Boolean))].sort(cmpTxt), cliente: new Map(cs.map(c => [c.ot, c.cliente])) }
  }, [q.data])
  const pick = useMemo(() => {
    const ots = new Set(selOt), clis = new Set(selCli)
    return (c: Fila) => (!ots.size || ots.has(c.ot)) && (!clis.size || clis.has(c.cliente ?? ''))
  }, [selOt, selCli])
  const [ver, setVer] = useState<'ot' | 'producto'>('ot')
  const puedeSinc = !!sinc.data?.puede_proponer
  // Con bodegas elegidas el estado depende de esas bodegas: se trae todo y se filtra aquí
  const estServ = alms.length || estado === 'sincerar' ? '' : estado
  const pq = useInvQuery(ver === 'producto' ? `contratos_producto|${estServ}` : 'contratos_producto|off',
    () => ver === 'producto' ? invApi.contratosProducto(estServ) : Promise.resolve(null))
  // Las filas elegidas se buscan en las filas cargadas: si cambian (otro estado o bodega), la selección se reinicia
  const [selDe, setSelDe] = useState(pq.data)
  if (selDe !== pq.data) { setSelDe(pq.data); if (ver === 'producto') setSelSinc(new Set()) }
  const rows = useMemo(() => {
    const f = filtro.trim().toUpperCase()
    const base: Fila[] = (ver === 'producto' ? pq.data?.filas : q.data?.contratos) ?? []
    const out = base.filter(c => pick(c) && (!f || c.ot.includes(f) || (c.cliente ?? '').toUpperCase().includes(f)
        || (esProducto(c) && (c.producto.toUpperCase().includes(f) || (c.glosa ?? '').toUpperCase().includes(f))))
      && (estado === '' || (estado === 'sincerar' ? motivosSincerar(c, sk(c), q.data?.corte).length > 0 : estado === 'stock' ? hay(c) : estado === 'curso' ? hay(c) || (c.avance_pct ?? 0) < 100 : !hay(c))))
    const val = (c: Fila) => sort.k === 'stock_kg' ? sk(c) : sort.k === 'contratado_kg' ? ctKg(c) : sort.k === 'por_fabricar_kg' ? pf(c) : sort.k === 'stock_und' ? su(c) : (c as unknown as Record<string, string | number | null>)[sort.k] ?? null
    // Vacíos siempre al final; empate por stock
    return out.sort((a, b) => {
      const x = val(a), y = val(b)
      if (x === y) return sk(b) - sk(a)
      if (x === null || x === '') return 1
      if (y === null || y === '') return -1
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : cmpTxt(String(x), String(y))
      return sort.desc ? -d : d
    })
  }, [q.data, pq.data, ver, filtro, estado, sort, pick, sk, su, hay, ctKg, pf])
  if (q.loading) return <LoadingBlock label="Cargando contratos…" />
  if (q.error) return <ErrorBlock message={q.error} onRetry={q.reload} />
  if (!q.data?.contratos.length) return <EmptyState title="Sin contratos en el APT">Aún no hay movimientos con lote de OT en los almacenes 647, 540 y ST.</EmptyState>
  const all = q.data.contratos.filter(pick)
  const H = (k: string, l: string, left = false) => <SortTh key={k} label={l} k={k} sort={sort.k} desc={sort.desc} onSort={onSort} align={left ? 'left' : 'right'} />
  const conStock = all.filter(c => sk(c) > 0)
  const stockKg = conStock.reduce((t, c) => t + sk(c), 0)
  const viejas = conStock.filter(c => (c.dias_stock ?? 0) > 60)
  const conFecha = all.filter(c => c.a_tiempo_pct !== null)
  const aTiempo = conFecha.length ? conFecha.reduce((t, c) => t + (c.a_tiempo_pct ?? 0), 0) / conFecha.length : null
  // Excel con la plantilla corporativa: las mismas filas, orden, columnas y bodegas que la tabla en pantalla
  const exportar = () => {
    const tn = (kg: number | null | undefined) => (kg === null || kg === undefined ? null : kg / 1000)
    const frac = (p: number | null) => (p === null ? null : p / 100)
    const prod = ver === 'producto'
    const cols: Array<[ColumnaReporte, (c: Fila) => ValorCelda]> = [
      [{ titulo: 'OT', ancho: 10, formato: 'codigo' }, c => c.ot],
      [{ titulo: 'Cliente', ancho: 34, formato: 'texto' }, c => c.cliente],
      ...(prod ? [
        [{ titulo: 'Código producto', ancho: 20, formato: 'texto' }, c => (esProducto(c) ? c.producto : null)],
        [{ titulo: 'Glosa', ancho: 40, formato: 'texto' }, c => (esProducto(c) ? c.glosa : null)],
        [{ titulo: 'Unidad', ancho: 8, formato: 'texto' }, c => (esProducto(c) ? c.unidad : null)],
      ] as Array<[ColumnaReporte, (c: Fila) => ValorCelda]> : [
        [{ titulo: 'Productos (ID)', ancho: 10, formato: 'entero' }, c => (esProducto(c) ? null : c.productos)],
      ] as Array<[ColumnaReporte, (c: Fila) => ValorCelda]>),
      [{ titulo: 'Lotes', ancho: 8, formato: 'entero' }, c => c.lotes],
      ...(prod ? [] : [
        [{ titulo: 'Contratado TN', ancho: 12, formato: 'tn', total: true }, c => tn(ctKg(c))],
        [{ titulo: 'Líneas sin peso', ancho: 10, formato: 'entero', alerta: v => typeof v === 'number' && v > 0 }, c => ctDe(c)?.sin_peso || null],
      ] as Array<[ColumnaReporte, (c: Fila) => ValorCelda]>),
      [{ titulo: 'Ingresado TN', ancho: 12, formato: 'tn', total: true }, c => tn(c.ingresado_kg)],
      ...(prod ? [] : [[{ titulo: 'Por fabricar TN', ancho: 12, formato: 'tn', total: true }, c => tn(pf(c))]] as Array<[ColumnaReporte, (c: Fila) => ValorCelda]>),
      [{ titulo: 'Despachado TN', ancho: 12, formato: 'tn', total: true }, c => tn(c.despachado_kg)],
      [{ titulo: 'Avance', ancho: 9, formato: 'pct' }, c => frac(c.avance_pct)],
      [{ titulo: alms.length ? `Stock TN (${alms.join(' · ')})` : 'Stock TN', ancho: 12, formato: 'tn', total: true }, c => tn(sk(c))],
      ...(prod ? [[{ titulo: 'Stock cantidad', ancho: 11, formato: 'cantidad' }, c => su(c) || null]] as Array<[ColumnaReporte, (c: Fila) => ValorCelda]> : []),
      ...ALMACENES.filter(ver1).map(a => [{ titulo: `${a} TN`, ancho: 10, formato: 'tn', total: true }, (c: Fila) => tn(c[KG[a]]) || null] as [ColumnaReporte, (c: Fila) => ValorCelda]),
      [{ titulo: 'Días en stock', ancho: 9, formato: 'dias', alerta: v => typeof v === 'number' && v > 60 }, c => (hay(c) ? c.dias_stock : null)],
      [{ titulo: 'Entrega comprometida', ancho: 15, formato: 'fecha' }, c => c.fecha_entrega],
      [{ titulo: 'A tiempo', ancho: 9, formato: 'pct' }, c => frac(c.a_tiempo_pct)],
      [{ titulo: 'Primer ingreso', ancho: 12, formato: 'fecha' }, c => c.primer_ingreso],
      [{ titulo: 'Último ingreso', ancho: 12, formato: 'fecha' }, c => c.ultimo_ingreso],
      [{ titulo: 'Última salida', ancho: 12, formato: 'fecha' }, c => c.ultima_salida],
      ...(estado === 'sincerar' ? [[{ titulo: 'Por qué sincerar', ancho: 36, formato: 'texto' }, c => motivosSincerar(c, sk(c), q.data?.corte).join(' · ')]] as Array<[ColumnaReporte, (c: Fila) => ValorCelda]> : []),
    ]
    const filtros = [`Vista: ${prod ? 'por OT y producto' : 'por OT'}`, `Estado: ${ESTADO_LABEL[estado]}`,
      ...(filtro.trim() ? [`Texto: «${filtro.trim()}»`] : []),
      ...(selOt.length ? [`OT: ${selOt.length > 5 ? `${selOt.slice(0, 5).join(', ')} y ${selOt.length - 5} más` : selOt.join(', ')}`] : []),
      ...(selCli.length ? [`Cliente: ${selCli.length > 3 ? `${selCli.slice(0, 3).join(', ')} y ${selCli.length - 3} más` : selCli.join(', ')}`] : []),
      `Bodegas: ${alms.length ? alms.join(' · ') : '647 · 540 · ST'}`]
    void descargarReporteCorporativo({
      titulo: prod ? 'CONTRATOS / OT POR PRODUCTO EN EL APT' : 'CONTRATOS / OT EN EL APT',
      subtitulo: `Inventario multi-almacén · ${fmtN(rows.length)} ${prod ? 'filas OT · producto' : 'OT'}`,
      hoja: prod ? 'OT por producto' : 'Contratos OT',
      archivo: `Contratos-OT-${prod ? 'producto-' : ''}APT-${q.data?.corte ?? ''}`,
      corte: q.data?.corte ? fmtDate(q.data.corte) : null,
      filtros,
      indicadores: [
        { etiqueta: 'OT con stock en el APT', valor: fmtN(conStock.length), detalle: `de ${fmtN(all.length)} OT ${selOt.length || selCli.length ? 'seleccionadas' : 'con movimiento'}` },
        { etiqueta: 'Stock comprometido', valor: fmtPeso(stockKg), detalle: `Saldo de lotes de OT en ${alms.length ? alms.join(' · ') : '647 · 540 · ST'}` },
        { etiqueta: 'OT con stock > 60 días', valor: fmtN(viejas.length), detalle: fmtPeso(viejas.reduce((t, c) => t + sk(c), 0)), tono: viejas.length ? 'ambar' : 'verde' },
        { etiqueta: 'Despachos a tiempo', valor: aTiempo === null ? '—' : `${fmtN1(aTiempo)} %`, detalle: 'Promedio por OT · guía con fecha ≤ entrega comprometida', tono: 'gris' },
      ],
      columnas: cols.map(([c]) => c),
      filas: rows.map(c => cols.map(([, v]) => v(c))),
      nota: `${NOTA_CONTRATOS} Pesos en toneladas (TN). Días en stock > 60 en rojo. El total suma solo las filas visibles si se usa el filtro de Excel.`,
      pie: 'JRM · Contratos / OT en el APT',
    })
  }
  return <>
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <KpiCard label="OT con stock en el APT" value={fmtN(conStock.length)} tone="navy" hint={`de ${fmtN(all.length)} OT ${selOt.length || selCli.length ? 'seleccionadas' : 'con movimiento'} · corte ${fmtDate(q.data?.corte)}`} />
      <KpiCard label="Stock comprometido" value={fmtPeso(stockKg)} hint={`Saldo de lotes de OT en ${alms.length ? alms.join(" · ") : "647 · 540 · ST"}`} />
      <KpiCard label="OT con stock > 60 días" value={fmtN(viejas.length)} tone={viejas.length ? 'warn' : 'ok'} hint={fmtPeso(viejas.reduce((t, c) => t + sk(c), 0))} />
      <KpiCard label="Despachos a tiempo" value={aTiempo === null ? '—' : `${fmtN1(aTiempo)} %`}
        hint="Promedio por OT · guía con fecha ≤ entrega comprometida" />
    </div>
    <ChartCard title={ver === 'producto' ? 'Contratos / OT por producto' : 'Contratos / OT'} subtitle={ver === 'producto' ? `${fmtN(rows.length)} filas OT · producto` : `${fmtN(rows.length)} OT`}
      info={NOTA_CONTRATOS}
      actions={<div className="flex flex-wrap gap-2">
        {puedeSinc && <button type="button" onClick={() => setBloque(true)} disabled={!selSinc.size} title={ver === 'producto' ? 'Marque los productos de OT que físicamente ya no tienen stock' : 'Marque las OT que físicamente ya no tienen stock'}
          className="flex min-h-9 items-center rounded-lg border border-red-300 bg-white px-3 text-xs font-semibold text-[#cf152d] disabled:opacity-50">{autoriza ? 'Sincerar a SF' : 'Proponer sinceramiento'}{selSinc.size ? ` (${fmtN(selSinc.size)} ${ver === 'producto' ? 'productos' : 'OT'})` : ''}</button>}
        <button type="button" onClick={exportar} disabled={!rows.length} className="flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-[#1F1D1B] disabled:opacity-50"><Download className="h-4 w-4" /> Excel</button></div>}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-slate-600">Ver
          <select value={ver} onChange={e => { setVer(e.target.value as 'ot' | 'producto'); setSelSinc(new Set()) }} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-2 text-sm">
            <option value="ot">Por OT</option><option value="producto">Por OT y producto</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600">Filtrar
          <input value={filtro} onChange={e => { setFiltro(e.target.value) }} placeholder={ver === 'producto' ? 'OT, cliente o producto' : 'OT o cliente'}className="mt-1 block min-h-10 w-56 rounded-lg border border-slate-300 px-2 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-600">Estado
          <select value={estado} onChange={e => { setEstado(e.target.value as Estado) }} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-2 text-sm">
            <option value="stock">Con stock en el APT</option><option value="curso">En curso (stock o avance &lt; 100 %)</option><option value="cerradas">Sin stock</option><option value="sincerar">Candidatos a sincerar</option><option value="">Todas</option>
          </select>
        </label>
        <div className="text-xs font-semibold text-slate-600">Contratos
          <div className="mt-1 flex gap-2">
            <MultiSelect label="OT" options={opts.ots} value={selOt} onChange={setSelOt} searchable width="w-80"
              render={o => <>{o} <span className="text-slate-400">· {opts.cliente.get(o) ?? '—'}</span></>} />
            <MultiSelect label="Cliente" options={opts.clientes} value={selCli} onChange={setSelCli} searchable width="w-80" />
            <MultiSelect label="Bodega" options={ALMACENES} value={alms} onChange={setAlms} render={a => ALMACEN_LABEL[a as AptAlmacen]} />
          </div>
        </div>
        <p className="pb-2 text-[11px] text-slate-500">Clic en un encabezado para ordenar.</p>
      </div>
      {ver === 'producto' && pq.loading && <LoadingBlock label="Cargando el detalle por producto…" />}
      {ver === 'producto' && pq.error && <ErrorBlock message={pq.error} onRetry={pq.reload} />}
      {!(ver === 'producto' && (pq.loading || pq.error)) && <Table empty={!rows.length} head={<tr>{puedeSinc && <th className={th}><input type="checkbox" aria-label="Elegir todas las filas visibles para sincerar" className="h-4 w-4"
          checked={rows.length > 0 && rows.every(c => selSinc.has(kSel(c)))} onChange={e => setSelSinc(e.target.checked ? new Set(rows.map(kSel)) : new Set())} /></th>}{H('ot', 'OT', true)}{ver === 'ot' && H('productos', 'ID')}{H('lotes', 'Lotes')}{H('cliente', 'Cliente', true)}{ver === 'producto' && <>{H('producto', 'Código', true)}{H('glosa', 'Glosa', true)}</>}{ver === 'ot' && <>{H('contratado_kg', 'Contratado')}<th className={`${th} text-right`}>Sin peso</th><th className={`${th} text-right`}>Sin cant.</th></>}{H('ingresado_kg', 'Ingresado')}{ver === 'ot' && <th className={`${th} text-right`}>% ingr.</th>}{ver === 'ot' && H('por_fabricar_kg', 'Por fabricar')}{H('despachado_kg', 'Despachado')}{ver === 'ot' && <th className={`${th} text-right`}>% desp.</th>}{H('avance_pct', 'Avance', true)}
        {H('stock_kg', 'Stock')}{ver === 'producto' && H('stock_und', 'Cantidad')}{ver1('647') && H('stock_647_kg', '647')}{ver1('540') && H('stock_540_kg', '540')}{ver1('ST') && H('stock_st_kg', 'ST')}{H('dias_stock', 'Días', true)}
        {H('fecha_entrega', 'Entrega', true)}{H('a_tiempo_pct', 'A tiempo')}{H('ultimo_ingreso', 'Último ingreso', true)}{H('ultima_salida', 'Última salida', true)}{estado === 'sincerar' && <th className={th}>Por qué</th>}</tr>}>
        {rows.map(c => <tr key={esProducto(c) ? `${c.ot}|${c.producto}` : c.ot} className="hover:bg-slate-50">
          {puedeSinc && <td className={td}><input type="checkbox" aria-label={esProducto(c) ? `Elegir ${c.producto} de la OT ${c.ot} para sincerar` : `Elegir la OT ${c.ot} para sincerar`} className="h-4 w-4" checked={selSinc.has(kSel(c))} onChange={() => elegir(kSel(c))} /></td>}
          <td className={td}><button type="button" onClick={() => setLotesDe({ ot: c.ot, producto: esProducto(c) ? c.producto : undefined })} title="Ver el stock disponible de la OT" className="font-bold text-[#1F1D1B] underline">{c.ot}</button></td>
          {!esProducto(c) && <td className={tdNum}>{fmtN(c.productos)}</td>}
          <td className={tdNum}><button type="button" onClick={() => setLotesDe({ ot: c.ot, producto: esProducto(c) ? c.producto : undefined })} title="Ver el stock disponible de los lotes" className="font-semibold text-[#1F1D1B] underline">{fmtN(c.lotes)}</button></td>
          <td className={td}><p className="max-w-56 truncate" title={c.cliente ?? ''}>{c.cliente ?? '—'}</p></td>
          {esProducto(c) && <><td className={`${td} whitespace-nowrap font-semibold`}>{c.producto}</td>
            <td className={td}><p className="max-w-64 truncate" title={c.glosa ?? ''}>{c.glosa ?? '—'}</p></td></>}
          {!esProducto(c) && <td className={`${tdNum} font-semibold`}>{ctKg(c) === null ? '—' : fmtPeso(ctKg(c)!)}</td>}
          {!esProducto(c) && <td className={tdNum}>{(ctDe(c)?.sin_peso ?? 0) > 0 ? <button type="button" onClick={() => setPesosDe({ ot: c.ot, cliente: c.cliente })} className="text-amber-700 underline decoration-dotted hover:text-amber-900" title="Ver los ítems del contrato sin peso y registrar su peso por unidad">{fmtN(ctDe(c)!.sin_peso)} de {fmtN(ctDe(c)!.lineas)}</button> : '—'}</td>}
          {!esProducto(c) && <td className={`${tdNum} text-amber-700`} title="Líneas del contrato con Cant_Contrato vacío en el ERP: el contratado puede estar incompleto">{(ctDe(c)?.sin_cantidad ?? 0) > 0 ? fmtN(ctDe(c)!.sin_cantidad!) : '—'}</td>}
          <td className={tdNum}>{fmtPeso(c.ingresado_kg)}</td>{!esProducto(c) && pct(c.ingresado_kg, c)}
          {!esProducto(c) && <td className={`${tdNum} font-semibold`}>{pf(c) === null ? '—' : pf(c)! > 0 ? fmtPeso(pf(c)!) : <span className="text-teal-700">Completo</span>}</td>}
          <td className={tdNum}>{fmtPeso(c.despachado_kg)}</td>{!esProducto(c) && pct(c.despachado_kg, c)}
          <td className={`${td} min-w-28`}><div className="flex items-center gap-2"><InlineBar value={c.avance_pct ?? 0} max={100} color={(c.avance_pct ?? 0) >= 100 ? '#0d9488' : '#1F1D1B'} /><span className="tabular-nums">{c.avance_pct === null ? '—' : `${fmtN(c.avance_pct)} %`}</span></div></td>
          <td className={`${tdNum} font-semibold`}>{sk(c) > 0 ? fmtPeso(sk(c)) : '—'}</td>
          {esProducto(c) && <td className={`${tdNum} font-semibold`}>{su(c) > 0 ? <>{fmtQty(su(c))} <span className="text-[10px] font-normal text-slate-500">{c.unidad ?? 'und'}</span></> : '—'}</td>}
          {ALMACENES.filter(ver1).map(a => <td key={a} className={tdNum}>{c[KG[a]] > 0 ? fmtPeso(c[KG[a]]) : '—'}</td>)}
          <td className={td}>{hay(c) ? <DiasPill dias={c.dias_stock} /> : '—'}</td>
          <td className={td}>{fmtDate(c.fecha_entrega)}</td><td className={tdNum}>{c.a_tiempo_pct === null ? '—' : `${fmtN(c.a_tiempo_pct)} %`}</td>
          <td className={td}>{fmtDate(c.ultimo_ingreso)}</td><td className={td}>{fmtDate(c.ultima_salida)}</td>
          {estado === 'sincerar' && <td className={td}><div className="flex gap-1">{motivosSincerar(c, sk(c), q.data?.corte).map(m => <span key={m} className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">{m}</span>)}</div></td>}
        </tr>)}
      </Table>}
    </ChartCard>
    {bloque && <SincProponer puedeAutorizar={autoriza} onClose={() => setBloque(false)} onDone={() => { setSelSinc(new Set()); sinc.reload() }}
      ots={ver === 'producto' ? porOt([...selSinc], pq.data?.filas ?? []) : [...selSinc].map(ot => { const c = all.find(x => x.ot === ot); return { ot, cliente: c?.cliente, kg: c?.stock_kg ?? 0 } })} />}
    {pesosDe && <PesosOtModal ot={pesosDe.ot} cliente={pesosDe.cliente} onClose={() => setPesosDe(null)} onGuardado={() => ct.reload()} />}
    {lotesDe && <StockLotesModal {...lotesDe} cliente={opts.cliente.get(lotesDe.ot)} alms={alms} onClose={() => setLotesDe(null)} onFicha={() => { setLotesDe(null); onOpen(lotesDe.ot) }} />}
  </>
}

// Filas OT|producto elegidas → una entrada por OT con sus productos
function porOt(keys: string[], filas: InvContratoProductoFila[]): SincOt[] {
  const m = new Map<string, SincOt & { productos: string[] }>()
  for (const k of keys) {
    const f = filas.find(x => `${x.ot}|${x.producto}` === k)
    if (!f) continue
    const o = m.get(f.ot) ?? { ot: f.ot, cliente: f.cliente, kg: 0, productos: [] }
    o.kg += f.stock_kg; o.productos.push(f.producto); m.set(f.ot, o)
  }
  return [...m.values()]
}

function exportFicha(d: InvContrato) {
  exportAptXlsx(`ot-${d.ot}-${d.corte ?? ''}`, {
    IDs: (d.productos ?? []).map(p => ({ ID: p.producto, Glosa: p.glosa ?? '', Unidad: p.unidad ?? '', Lotes: p.lotes.join(', '),
      Ingresado: p.ingresado, Producido: p.producido, Despachado: p.despachado, 'Otras salidas': p.otras_salidas,
      'Stock 647': p.stock_647, 'Stock 540': p.stock_540, 'Stock ST': p.stock_st, 'Stock total': p.stock, 'Stock kg': p.stock_kg, 'Stock TN': Math.round(p.stock_kg) / 1000,
      'Ingresado kg': p.ingresado_kg, 'Despachado kg': p.despachado_kg, Diferencia: p.diferencia,
      'Último ingreso': p.ultimo_ingreso ?? '', 'Última salida': p.ultima_salida ?? '', 'Días en APT': p.dias_apt ?? '', Guías: p.guias })),
    Guías: (d.guias ?? []).map(g => ({ Guía: g.numero, Fecha: g.fecha, Almacén: g.almacen, Cliente: g.cliente ?? '', Líneas: g.lineas, Cantidad: g.cantidad, Kg: g.kg,
      'Entrega comprometida': g.fecha_entrega ?? '', 'A tiempo': g.a_tiempo === null ? '' : g.a_tiempo ? 'Sí' : 'No',
      'Viaje TMS': g.tms?.numero ?? '', Estado: g.tms?.estado ?? '', Placa: g.tms?.placa ?? '', Conductor: g.tms?.conductor ?? '', Llegada: g.tms?.llegada ?? '' })),
    Lotes: (d.lotes ?? []).map(l => ({ Lote: l.lote, Líneas: l.lineas, 'Ingresado kg': l.ingresado_kg, 'Despachado kg': l.despachado_kg })),
  })
}

function Ficha({ q, onOpen }: { q: string; onOpen: (q: string) => void }) {
  const r = useInvQuery(`contrato|${q}`, () => invApi.contrato(q))
  const [kardexId, setKardexId] = useState('')
  const verKardex = (p: string) => { setKardexId(p); document.getElementById('kardex')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  if (r.loading) return <LoadingBlock label={`Buscando la OT ${q}…`} />
  if (r.error) return <ErrorBlock message={r.error} onRetry={r.reload} />
  const d = r.data
  if (!d) return null
  if (!d.encontrado || !d.resumen) {
    return <>
      <EmptyState title={`La OT ${d.ot} no tiene movimientos en el APT`}>Revise el número o búsquelo en <Link href={`/apt/trazabilidad?q=${encodeURIComponent(q)}`} className="font-semibold text-[#1F1D1B] underline">Trazabilidad</Link> (todas las bodegas).</EmptyState>
      <AvanceContrato q={q} ot={d.ot} productos={[]} />
    </>
  }
  const s = d.resumen
  return <>
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Contrato / OT</p>
        <h2 className="text-2xl font-black text-[#1F1D1B]">{d.ot}</h2>
        <p className="text-sm font-semibold text-slate-700">{s.cliente ?? 'Cliente no identificado'}</p>
        <p className="mt-1 text-xs text-slate-500">{fmtN(s.productos)} ID · {fmtN(s.lotes)} lotes · {fmtN(s.guias)} guías · corte {fmtDate(d.corte)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => verKardex('')} className="flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-[#1F1D1B]">Ingresos, salidas y saldo</button>
        <Link href={`/apt/estadia?ver=producto&ot=${encodeURIComponent(d.ot)}`} className="flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-[#1F1D1B]">Estadía por ID</Link>
        <Link href={`/apt/trazabilidad?q=${encodeURIComponent(d.ot)}`} className="flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-[#1F1D1B]">Trazabilidad</Link>
        <button type="button" onClick={() => exportFicha(d)} className="flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-[#1F1D1B]"><Download className="h-4 w-4" /> Excel</button>
      </div>
    </div>
    {d.stock_al_dia === false && <p className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><AlertTriangle className="h-4 w-4" /> El stock es del último recálculo; hay cargas pendientes de recalcular.</p>}
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <KpiCard label="Avance de despacho" value={s.avance_pct === null ? '—' : `${fmtN1(s.avance_pct)} %`} tone="navy" hint={`${fmtPeso(s.despachado_kg)} despachado de ${fmtPeso(s.ingresado_kg)} ingresado`} />
      <KpiCard label="Stock en el APT" value={fmtPeso(s.stock_kg)} tone={s.stock_kg > 0 ? 'warn' : 'ok'} hint={`647: ${fmtPeso(s.stock_647_kg)} · 540: ${fmtPeso(s.stock_540_kg)} · ST: ${fmtPeso(s.stock_st_kg)}`} />
      <KpiCard label="Despachos a tiempo" value={s.a_tiempo_pct === null ? '—' : `${fmtN1(s.a_tiempo_pct)} %`} tone={s.a_tiempo_pct === null ? 'default' : s.a_tiempo_pct >= 90 ? 'ok' : 'warn'}
        hint={s.fecha_entrega_min ? `Entrega comprometida ${fmtDate(s.fecha_entrega_min)}${s.fecha_entrega_max && s.fecha_entrega_max !== s.fecha_entrega_min ? ` – ${fmtDate(s.fecha_entrega_max)}` : ''}` : 'Sin fecha de entrega en las guías'} />
      <KpiCard label="Movimiento" value={fmtDate(s.ultima_salida ?? s.ultimo_ingreso)} hint={`Primer ingreso ${fmtDate(s.primer_ingreso)} · último ingreso ${fmtDate(s.ultimo_ingreso)} · última salida ${fmtDate(s.ultima_salida)}`} />
    </div>
    <AvanceContrato q={q} ot={d.ot} cliente={s.cliente} productos={d.productos ?? []} onKardex={verKardex} />
    <div id="kardex" className="scroll-mt-4"><Kardex ot={d.ot} productos={d.productos ?? []} producto={kardexId} onProducto={setKardexId} /></div>
    <ChartCard title="Guías de despacho" subtitle={`${fmtN(d.guias?.length ?? 0)} guías · viaje del TMS cuando la guía está registrada en Documentos`}>
      <Table empty={!d.guias?.length} head={<tr><th className={th}>Guía</th><th className={`${th} text-right`}>Líneas</th><th className={th}>Fecha</th><th className={th}>Almacén</th><th className={th}>Cliente</th><th className={`${th} text-right`}>Peso</th>
        <th className={th}>Entrega comprometida</th><th className={th}>Cumplimiento</th><th className={th}>Viaje TMS</th><th className={th}>Estado</th><th className={th}>Placa</th><th className={th}>Conductor</th></tr>}>
        {d.guias?.map(g => <tr key={g.numero} className="hover:bg-slate-50">
          <td className={td}><Link href={`/apt/trazabilidad?q=${encodeURIComponent(g.numero)}`} className="font-semibold text-[#1F1D1B] underline">{g.numero}</Link></td><td className={tdNum}>{fmtN(g.lineas)}</td>
          <td className={td}>{fmtDate(g.fecha)}</td><td className={td}><AlmacenTag almacen={g.almacen} /></td>
          <td className={td}><p className="max-w-52 truncate" title={g.cliente ?? ''}>{g.cliente ?? '—'}</p></td><td className={tdNum}>{fmtPeso(g.kg)}</td>
          <td className={td}>{fmtDate(g.fecha_entrega)}</td>
          <td className={td}>{g.a_tiempo === null ? '—' : <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${g.a_tiempo ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>{g.a_tiempo ? 'A tiempo' : 'Fuera de plazo'}</span>}</td>
          <td className={td}>{g.tms ? <>
            <Link href={`/despacho/documentos?despacho=${g.tms.dispatch_id}&vista=historial${g.tms.programado ? `&desde=${g.tms.programado.slice(0, 10)}` : ''}`} className="font-semibold text-[#1F1D1B] underline">{g.tms.numero ?? 'Viaje'}</Link>
          </> : <span className="text-slate-400">Sin registro</span>}</td>
          <td className={td}>{g.tms?.estado?.replaceAll('_', ' ') || '—'}</td><td className={td}>{g.tms?.placa || '—'}</td><td className={td}><Cut max="max-w-48">{g.tms?.conductor || '—'}</Cut></td>
        </tr>)}
      </Table>
    </ChartCard>
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <ChartCard title="Lotes de la OT">
        <Table empty={!d.lotes?.length} head={<tr><th className={th}>Lote</th><th className={`${th} text-right`}>Líneas</th><th className={`${th} text-right`}>Ingresado</th><th className={`${th} text-right`}>Despachado</th></tr>}>
          {d.lotes?.map(l => <tr key={l.lote}><td className={td}><Link href={`/apt/trazabilidad?q=${encodeURIComponent(l.lote)}`} className="font-semibold text-[#1F1D1B] underline">{l.lote}</Link></td>
            <td className={tdNum}>{fmtN(l.lineas)}</td><td className={tdNum}>{fmtPeso(l.ingresado_kg)}</td><td className={tdNum}>{fmtPeso(l.despachado_kg)}</td></tr>)}
        </Table>
      </ChartCard>
      <ChartCard title="OT parecidas" subtitle="Un dígito de diferencia: revise si algún lote se digitó mal" info="Lotes del APT cuya OT difiere en un dígito de esta (por ejemplo 16339 y 16389).">
        <Table empty={!d.sospechosos?.length} head={<tr><th className={th}>OT</th><th className={th}>Lotes</th><th className={`${th} text-right`}>Líneas</th></tr>}>
          {d.sospechosos?.map(x => <tr key={x.ot}><td className={td}><button type="button" onClick={() => onOpen(x.ot)} className="font-semibold text-[#1F1D1B] underline">{x.ot}</button></td>
            <td className={td}><Cut max="max-w-72">{x.lotes.join(', ')}</Cut></td><td className={tdNum}>{fmtN(x.lineas)}</td></tr>)}
        </Table>
      </ChartCard>
    </div>
    <p className="text-[11px] text-slate-500">Almacenes: {Object.values(ALMACEN_LABEL).join(' · ')}.</p>
  </>
}
