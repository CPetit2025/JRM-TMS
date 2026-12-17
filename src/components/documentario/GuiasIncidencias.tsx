'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Plus, RefreshCw, Search } from 'lucide-react'
import { toast } from 'sonner'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { StatusBadge } from '@/components/ui/status-badge'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { INCIDENCIA_LABEL, type GuiaIncidencia, type IncidenciaTipo } from '@/lib/documentario/guias-types'
import { fechaHoraPe, fechaPe, incidenciaLabel, listarIncidencias, rpcEscritura } from '@/lib/documentario/guias-ui'
import { GuiasIncidenciaModal } from './GuiasIncidenciaModal'

const COLS: { h: string; v: (i: GuiaIncidencia) => string | number | null }[] = [
  { h: 'Fecha', v: i => i.fecha_reporte }, { h: 'Guía', v: i => i.guia }, { h: 'Cliente', v: i => i.cliente }, { h: 'Tipo', v: i => incidenciaLabel(i.tipo) },
  { h: 'Detalle', v: i => i.detalle }, { h: 'Reportado por', v: i => i.reportado_por }, { h: 'Estado', v: i => i.estado },
]
const norm = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Pestaña «Incidencias»: lista con filtros por estado y tipo, registrar y cerrar. */
export function GuiasIncidencias({ canWrite }: { canWrite: boolean }) {
  const supabase = useMemo(() => createClient(), [])
  const [estado, setEstado] = useState<'ABIERTA' | 'CERRADA' | ''>('ABIERTA')
  const [tipo, setTipo] = useState<IncidenciaTipo | ''>('')
  const [buscar, setBuscar] = useState('')
  const [filas, setFilas] = useState<GuiaIncidencia[] | null>(null)
  const [error, setError] = useState('')
  const [cargando, setCargando] = useState(true)
  const [registrar, setRegistrar] = useState(false)
  const [cerrando, setCerrando] = useState<string | null>(null)

  const consulta = useRef(0)
  const cargar = useCallback(async () => {
    const n = ++consulta.current
    setCargando(true)
    try { const r = await listarIncidencias(supabase, { estado, tipo }); if (n === consulta.current) { setFilas(r); setError('') } }
    catch (e) { if (n === consulta.current) { setError(e instanceof Error ? e.message : 'No se pudo consultar las incidencias'); setFilas(f => f ?? []) } }
    finally { if (n === consulta.current) setCargando(false) }
  }, [supabase, estado, tipo])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargar() }, [cargar])

  const visibles = useMemo(() => {
    const q = norm(buscar.trim())
    return (filas ?? []).filter(i => (!estado || i.estado === estado) && (!tipo || i.tipo === tipo)
      && (!q || [i.guia, i.cliente, i.detalle, i.reportado_por].some(v => norm(v).includes(q))))
  }, [filas, estado, tipo, buscar])
  const pg = usePagination(visibles, 'guias-incidencias', (i, col) => COLS[col]?.v(i) ?? null)

  const cerrar = async (i: GuiaIncidencia) => {
    setCerrando(i.id)
    try { await rpcEscritura(supabase, 'guias_doc_incidencia', { p_accion: 'cerrar', p_datos: { id: i.id } }); toast.success(`Incidencia de ${i.guia} cerrada`); void cargar() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo cerrar la incidencia') } finally { setCerrando(null) }
  }

  return <div className="space-y-3">
    <FilterToolbar label="Filtros de incidencias" onClear={estado !== 'ABIERTA' || tipo || buscar ? () => { setEstado('ABIERTA'); setTipo(''); setBuscar('') } : undefined}>
      <FilterField label="Buscar" className="min-w-52 flex-1 basis-56">
        <span className="relative block"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-[#8A847E]" />
          <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Guía, cliente o detalle" className={`${filterControl} pl-9`} /></span></FilterField>
      <FilterField label="Estado" className="w-36"><select value={estado} onChange={e => setEstado(e.target.value as typeof estado)} className={filterControl}>
        <option value="ABIERTA">Abiertas</option><option value="CERRADA">Cerradas</option><option value="">Todas</option></select></FilterField>
      <FilterField label="Tipo" className="w-72"><select value={tipo} onChange={e => setTipo(e.target.value as IncidenciaTipo | '')} className={filterControl}>
        <option value="">Todos</option>{(Object.keys(INCIDENCIA_LABEL) as IncidenciaTipo[]).map(t => <option key={t} value={t}>{INCIDENCIA_LABEL[t]}</option>)}</select></FilterField>
      <button type="button" onClick={() => void cargar()} disabled={cargando} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50">
        <RefreshCw aria-hidden className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />Recargar</button>
      {canWrite && <button type="button" onClick={() => setRegistrar(true)} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-jrm-navy px-3 text-sm font-semibold text-white hover:bg-jrm-navy-dark"><Plus aria-hidden className="h-4 w-4" />Registrar incidencia</button>}
    </FilterToolbar>

    {error && <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}

    <section aria-label="Incidencias de guías" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      {filas === null ? <p role="status" className="flex justify-center p-8"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando…</span></p>
        : !visibles.length ? <p className="p-6 text-center text-sm text-[#6B655F]">Sin incidencias con estos filtros.</p>
        : <>
          <div className="overflow-x-auto"><DataTable dense onSortChange={pg.onSortChange} className="min-w-[1000px] text-xs">
            <thead><tr>{COLS.map(c => <th key={c.h} scope="col">{c.h}</th>)}{canWrite && <th scope="col" className="text-right">Acciones</th>}</tr></thead>
            <tbody>{pg.pageRows.map(i => <tr key={i.id} className="border-t border-[#EFECE8] align-top">
              <td className="whitespace-nowrap p-2">{fechaPe(i.fecha_reporte)}</td>
              <td className="whitespace-nowrap p-2 font-semibold">{i.guia}</td>
              <td className="max-w-56 p-2">{i.cliente || '—'}</td>
              <td className="max-w-56 p-2">{incidenciaLabel(i.tipo)}</td>
              <td className="max-w-80 p-2">{i.detalle || '—'}</td>
              <td className="p-2">{i.reportado_por || '—'}</td>
              <td className="whitespace-nowrap p-2"><StatusBadge tone={i.estado === 'ABIERTA' ? 'warning' : 'neutral'}>{i.estado === 'ABIERTA' ? 'Abierta' : 'Cerrada'}</StatusBadge>
                {i.cerrada_at && <span className="block pt-0.5 text-[#6B655F]">{fechaHoraPe(i.cerrada_at)}</span>}</td>
              {canWrite && <td className="p-2 text-right">{i.estado === 'ABIERTA' && <button type="button" disabled={cerrando === i.id} onClick={() => void cerrar(i)} aria-label={`Cerrar incidencia de ${i.guia}`}
                className="h-8 rounded-md border border-[#C9C4BE] bg-white px-2.5 font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50">{cerrando === i.id ? 'Cerrando…' : 'Cerrar'}</button>}</td>}
            </tr>)}</tbody>
          </DataTable></div>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="incidencias" compact />
        </>}
    </section>
    {registrar && <GuiasIncidenciaModal onClose={() => setRegistrar(false)} onDone={() => { setRegistrar(false); void cargar() }} />}
  </div>
}
