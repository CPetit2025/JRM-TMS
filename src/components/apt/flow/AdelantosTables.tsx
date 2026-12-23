'use client'
import { DataTable } from '@/components/ui/data-table'
import { Cut } from '@/components/ui/cut'
import { TablePagination } from '@/components/ui/table-pagination'
import { usePagination } from '@/lib/use-pagination'

import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { fmtDate, fmtDias, fmtInt, fmtTn } from '@/lib/apt/format'
import { exportAptXlsx } from '@/lib/apt/export'
import type { FlowAdelantos } from '@/lib/apt/flowTypes'
import { ExportButton, Segmented, SortTh, sortRows, type SortState } from '@/components/apt/TfcShared'
import { short } from '@/components/apt/dashCharts'
import { AlmacenBadge, HATCH_BG, TraceLink } from './TrazaParts'
import { ASIG_COLOR, REASIG_COLOR } from './AdelantosCharts'

// Tablas de la página "Adelantos y 540": cambios de lote (asignación / reasignación), contratos y consumos internos

type Cambio = FlowAdelantos['cambios'][number]
type Consumo = FlowAdelantos['consumos'][number]
type Contrato = FlowAdelantos['contratos'][number]

const norm = (s: unknown) => String(s ?? '').toLowerCase()
const matches = (q: string, ...vals: unknown[]) => !q || vals.some(v => norm(v).includes(q))

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="relative block">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        className="w-56 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2 text-xs outline-none focus:border-[#1F1D1B] focus:ring-2 focus:ring-[#1F1D1B]/10" />
    </label>
  )
}

export function ClaseBadge({ clase }: { clase: 'ASIGNACION' | 'REASIGNACION' }) {
  const a = clase === 'ASIGNACION'
  const c = a ? ASIG_COLOR : REASIG_COLOR
  return (
    <span className="inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold"
      style={{ color: a ? '#b45309' : c, borderColor: `${c}66`, background: `${c}14` }}
      title={a ? 'Asignación de contrato: el adelanto (sin contrato) pasa a un lote de contrato' : 'Reasignación: el material cambia de una OT a otra'}>
      {a ? 'Asignación' : 'Reasignación'}
    </span>
  )
}

type Clase = 'TODAS' | 'ASIGNACION' | 'REASIGNACION'

export function CambiosTable({ rows }: { rows: Cambio[] }) {
  const [clase, setClase] = useState<Clase>('TODAS')
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortState>({ key: 'fecha', desc: true })

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return sortRows(rows.filter(r => (clase === 'TODAS' || r.clase === clase)
      && matches(s, r.lote, r.lote_destino, r.producto, r.glosa, r.cliente, r.documento)), sort)
  }, [rows, clase, q, sort])
  const pg = usePagination(filtered, 'apt-adelantos-cambios')
  const onSort = (s: SortState) => { setSort(s); pg.setPage(1) }
  const tot = filtered.reduce((acc, r) => acc + r.tn, 0)
  const ini = filtered.reduce((acc, r) => acc + (r.inicial_tn || 0), 0)

  const doExport = () => exportAptXlsx('APT_flujo_cambios_lote', {
    'Cambios de lote': filtered.map(r => ({
      Fecha: fmtDate(r.fecha), Clase: r.clase === 'ASIGNACION' ? 'Asignación' : 'Reasignación', Desde: r.desde, Hacia: r.hacia,
      'Lote origen': r.lote, 'Lote destino': r.lote_destino, Producto: r.producto, Glosa: r.glosa, Documento: r.documento, Cliente: r.cliente,
      TN: r.tn, 'Días espera': r.dias_espera, 'TN de stock previo': r.inicial_tn,
    })),
  })

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented<Clase> label="Clase de cambio" value={clase} onChange={v => { setClase(v); pg.setPage(1) }} options={[
            { value: 'TODAS', label: 'Todas' }, { value: 'ASIGNACION', label: 'Asignación' }, { value: 'REASIGNACION', label: 'Reasignación' },
          ]} />
          <SearchBox value={q} onChange={v => { setQ(v); pg.setPage(1) }} placeholder="Lote, producto, cliente, documento…" />
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[11px] tabular-nums text-slate-500">{fmtInt(filtered.length)} filas · <b className="text-slate-700">{fmtTn(tot)} TN</b> · {fmtTn(ini)} TN de stock previo</span>
          <ExportButton onClick={doExport} disabled={!filtered.length} />
        </div>
      </div>
      <div className="max-h-[560px] overflow-auto">
        <DataTable className="whitespace-nowrap w-full min-w-[1100px] text-xs">
          <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <SortTh k="fecha" sort={sort} onSort={onSort} right={false}>Fecha</SortTh>
              <SortTh k="clase" sort={sort} onSort={onSort} right={false}>Clase</SortTh>
              <SortTh k="desde" sort={sort} onSort={onSort} right={false}>Desde</SortTh>
              <SortTh k="hacia" sort={sort} onSort={onSort} right={false}>Hacia</SortTh>
              <SortTh k="documento" sort={sort} onSort={onSort} right={false}>Documento</SortTh>
              <SortTh k="lote" sort={sort} onSort={onSort} right={false}>Lote origen</SortTh>
              <SortTh k="lote_destino" sort={sort} onSort={onSort} right={false}>Lote destino</SortTh>
              <SortTh k="producto" sort={sort} onSort={onSort} right={false}>Producto</SortTh>
              <SortTh k="glosa" sort={sort} onSort={onSort} right={false}>Glosa</SortTh>
              <SortTh k="cliente" sort={sort} onSort={onSort} right={false}>Cliente</SortTh>
              <SortTh k="tn" sort={sort} onSort={onSort}>TN</SortTh>
              <SortTh k="dias_espera" sort={sort} onSort={onSort} title="Días desde la producción del adelanto hasta que se le asignó el contrato">Días espera</SortTh>
              <SortTh k="inicial_tn" sort={sort} onSort={onSort} title="Parte que venía del stock previo (sin fecha de producción)">Stock previo</SortTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pg.pageRows.map((r, i) => (
              <tr key={i} className="hover:bg-slate-50">
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{fmtDate(r.fecha)}</td>
                <td className="px-3 py-2"><ClaseBadge clase={r.clase} /></td>
                <td className="px-3 py-2"><AlmacenBadge almacen={r.desde} short /></td>
                <td className="px-3 py-2"><AlmacenBadge almacen={r.hacia} short /></td>
                <td className="px-3 py-2 text-slate-600">{r.documento || '—'}</td>
                <td className="px-3 py-2"><TraceLink q={r.lote} /></td>
                <td className="px-3 py-2"><TraceLink q={r.lote_destino} /></td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-700">{r.producto}</td>
                <td className="px-3 py-2 text-slate-600"><Cut max="max-w-64">{r.glosa || '—'}</Cut></td>
                <td className="max-w-[200px] truncate px-3 py-2 text-slate-600" title={r.cliente || ''}>{short(r.cliente, 40)}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-800">{fmtTn(r.tn)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{fmtDias(r.dias_espera)}</td>
                <td className="px-3 py-2 text-right">
                  {r.inicial_tn > 0
                    ? <span className="inline-flex rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-slate-600" style={{ background: HATCH_BG }}>{fmtTn(r.inicial_tn)}</span>
                    : <span className="text-slate-300">—</span>}
                </td>
              </tr>
            ))}
            {!filtered.length && <tr><td colSpan={13} className="p-6 text-center text-sm text-slate-500">Sin cambios de lote con estos criterios.</td></tr>}
          </tbody>
        </DataTable>
      </div>
      {pg.total > 25 && <TablePagination compact total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="registros" />}
    </div>
  )
}

export function ContratosTable({ rows }: { rows: Contrato[] }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortState>({ key: 'tn', desc: true })
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return sortRows(rows.filter(r => matches(s, r.contrato, r.cliente)), sort)
  }, [rows, q, sort])
  const pg = usePagination(filtered, 'apt-adelantos-contratos')
  const onSort = (s: SortState) => { setSort(s); pg.setPage(1) }
  const doExport = () => exportAptXlsx('APT_flujo_contratos_asignados', {
    Contratos: filtered.map(r => ({
      Contrato: r.contrato, Cliente: r.cliente, Clase: r.clase === 'ASIGNACION' ? 'Asignación' : 'Reasignación', TN: r.tn,
      'Lotes de origen': r.lotes_origen, Primera: fmtDate(r.primera), Última: fmtDate(r.ultima),
    })),
  })
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
        <SearchBox value={q} onChange={v => { setQ(v); pg.setPage(1) }} placeholder="Contrato o cliente…" />
        <ExportButton onClick={doExport} disabled={!filtered.length} />
      </div>
      <div className="max-h-[420px] overflow-auto">
        <DataTable className="whitespace-nowrap w-full min-w-[640px] text-xs">
          <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <SortTh k="contrato" sort={sort} onSort={onSort} right={false}>Contrato</SortTh>
              <SortTh k="cliente" sort={sort} onSort={onSort} right={false}>Cliente</SortTh>
              <SortTh k="clase" sort={sort} onSort={onSort} right={false}>Clase</SortTh>
              <SortTh k="tn" sort={sort} onSort={onSort}>TN</SortTh>
              <SortTh k="lotes_origen" sort={sort} onSort={onSort} title="Lotes de adelanto u OT de los que vino el material">Lotes origen</SortTh>
              <SortTh k="primera" sort={sort} onSort={onSort}>Primera</SortTh>
              <SortTh k="ultima" sort={sort} onSort={onSort}>Última</SortTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pg.pageRows.map(r => (
              <tr key={`${r.contrato}-${r.clase}`} className="hover:bg-slate-50">
                <td className="whitespace-nowrap px-3 py-2"><TraceLink q={r.contrato} /></td>
                <td className="max-w-[220px] truncate px-3 py-2 text-slate-600" title={r.cliente || ''}>{short(r.cliente, 42)}</td>
                <td className="px-3 py-2"><ClaseBadge clase={r.clase} /></td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-800">{fmtTn(r.tn)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{fmtInt(r.lotes_origen)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-slate-600">{fmtDate(r.primera)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-slate-600">{fmtDate(r.ultima)}</td>
              </tr>
            ))}
            {!filtered.length && <tr><td colSpan={7} className="p-6 text-center text-sm text-slate-500">Sin contratos con estos criterios.</td></tr>}
          </tbody>
        </DataTable>
      </div>
      {pg.total > 25 && <TablePagination compact total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="registros" />}
    </div>
  )
}

export function ConsumosTable({ rows }: { rows: Consumo[] }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortState>({ key: 'fecha', desc: true })
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return sortRows(rows.filter(r => matches(s, r.lote, r.producto, r.glosa, r.numrel, r.docrel, r.almacen, r.documento)), sort)
  }, [rows, q, sort])
  const pg = usePagination(filtered, 'apt-adelantos-consumos')
  const onSort = (s: SortState) => { setSort(s); pg.setPage(1) }
  const tot = filtered.reduce((acc, r) => acc + r.tn, 0)
  const doExport = () => exportAptXlsx('APT_flujo_consumos_internos', {
    Consumos: filtered.map(r => ({
      Fecha: fmtDate(r.fecha), Almacén: r.almacen, Lote: r.lote, 'OP/OT (NumRel)': r.numrel, DocRel: r.docrel, Documento: r.documento,
      Producto: r.producto, Glosa: r.glosa, Cliente: r.cliente, TN: r.tn,
    })),
  })
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
        <SearchBox value={q} onChange={v => { setQ(v); pg.setPage(1) }} placeholder="Lote, OP/OT, DocRel, producto…" />
        <div className="flex items-center gap-3">
          <span className="text-[11px] tabular-nums text-slate-500">{fmtInt(filtered.length)} filas · <b className="text-slate-700">{fmtTn(tot)} TN</b></span>
          <ExportButton onClick={doExport} disabled={!filtered.length} />
        </div>
      </div>
      <div className="max-h-[460px] overflow-auto">
        <DataTable className="whitespace-nowrap w-full min-w-[900px] text-xs">
          <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <SortTh k="fecha" sort={sort} onSort={onSort} right={false}>Fecha</SortTh>
              <SortTh k="almacen" sort={sort} onSort={onSort} right={false}>Almacén</SortTh>
              <SortTh k="lote" sort={sort} onSort={onSort} right={false}>Lote</SortTh>
              <SortTh k="numrel" sort={sort} onSort={onSort} right={false} title="OP u OT que consumió el material (NumRel)">OP / OT</SortTh>
              <SortTh k="docrel" sort={sort} onSort={onSort} right={false}>DocRel</SortTh>
              <SortTh k="documento" sort={sort} onSort={onSort} right={false}>Documento</SortTh>
              <SortTh k="producto" sort={sort} onSort={onSort} right={false}>Producto</SortTh>
              <SortTh k="glosa" sort={sort} onSort={onSort} right={false}>Glosa</SortTh>
              <SortTh k="tn" sort={sort} onSort={onSort}>TN</SortTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pg.pageRows.map((r, i) => (
              <tr key={i} className="hover:bg-slate-50">
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{fmtDate(r.fecha)}</td>
                <td className="px-3 py-2"><AlmacenBadge almacen={r.almacen} short /></td>
                <td className="whitespace-nowrap px-3 py-2"><TraceLink q={r.lote} /></td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-700">{r.numrel || '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-600">{r.docrel || '—'}</td>
                <td className="px-3 py-2 text-slate-600">{r.documento || '—'}</td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-700">{r.producto}</td>
                <td className="px-3 py-2 text-slate-600"><Cut max="max-w-72">{r.glosa || '—'}</Cut></td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-800">{fmtTn(r.tn)}</td>
              </tr>
            ))}
            {!filtered.length && <tr><td colSpan={9} className="p-6 text-center text-sm text-slate-500">Sin consumos internos con estos criterios.</td></tr>}
          </tbody>
        </DataTable>
      </div>
      {pg.total > 25 && <TablePagination compact total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="registros" />}
    </div>
  )
}
