'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, Undo2 } from 'lucide-react'
import Link from 'next/link'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { InlineStatusBar } from '@/components/ui/inline-status-bar'
import { StatusBadge } from '@/components/ui/status-badge'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import { missingLabel } from '@/lib/dispatch-detail'
import { DOCUMENTARY_LABEL, type DocumentaryStatus } from '@/components/despacho/DocumentaryClosure'
import { MODALIDAD_LABEL, RETORNO_DIAS_LIMITE, type GuiaDoc, type GuiaFaltante, type GuiasListado } from '@/lib/documentario/guias-types'
import { diasTexto, fechaPe, fmtEntero, limaHoy, vencida } from '@/lib/documentario/guias-ui'
import { GuiasRetornoModal } from './GuiasRetornoModal'

const COLS_PEND: { h: string; v: (g: GuiaDoc) => string | number | null; num?: boolean }[] = [
  { h: 'Días sin retorno', v: g => g.dias_sin_retorno, num: true }, { h: 'Fecha', v: g => g.fecha }, { h: 'Guía', v: g => g.guia }, { h: 'OT', v: g => g.ot },
  { h: 'Cliente', v: g => g.cliente }, { h: 'Transportista', v: g => g.transportista }, { h: 'Placa', v: g => g.placa }, { h: 'Conductor', v: g => g.conductor },
  { h: 'Destino', v: g => g.distrito || g.region },
]
const COLS_FALT: { h: string; v: (r: GuiaFaltante) => string | number | null }[] = [
  { h: 'Fecha', v: r => r.fecha }, { h: 'OT', v: r => r.ot }, { h: 'Cliente', v: r => r.cliente }, { h: 'Guías', v: r => r.guias.join(', ') },
  { h: 'Qué falta', v: r => r.missing.length }, { h: 'Estado', v: r => r.status },
]
const TONO_CIERRE: Record<string, 'warning' | 'danger' | 'info' | 'success'> = { PENDIENTE: 'warning', OBSERVADO: 'danger', EN_VALIDACION: 'info', COMPLETO: 'success' }

/** Pestaña «Retorno pendiente»: guías sin cargo de retorno por antigüedad y lo que falta por servicio. */
export function GuiasRetornoPendiente({ canWrite }: { canWrite: boolean }) {
  const supabase = useMemo(() => createClient(), [])
  // Sin «desde» por defecto: las guías más antiguas son las más vencidas
  const [desde, setDesde] = useState('')
  const [truncado, setTruncado] = useState(false)
  const [hasta, setHasta] = useState(limaHoy)
  const [vista, setVista] = useState<'TODAS' | 'VENCIDAS' | 'EN_PLAZO'>('TODAS')
  const [pendientes, setPendientes] = useState<GuiaDoc[] | null>(null)
  const [faltantes, setFaltantes] = useState<GuiaFaltante[] | null>(null)
  const [error, setError] = useState('')
  const [cargando, setCargando] = useState(true)
  const [retorno, setRetorno] = useState<GuiaDoc[] | null>(null)

  const consulta = useRef(0)
  const cargar = useCallback(async () => {
    const n = ++consulta.current
    setCargando(true)
    const [lista, falt] = await Promise.all([
      supabase.rpc('guias_doc_listar', { p_filtros: { ...(desde ? { desde } : {}), hasta, retorno: 'PENDIENTE' } }),
      supabase.rpc('guias_doc_faltantes', { p_desde: desde || null, p_hasta: hasta }),
    ])
    if (n !== consulta.current) return
    const errores = [lista.error && `guías pendientes: ${errorMessage(lista.error)}`, falt.error && `faltantes por servicio: ${errorMessage(falt.error)}`].filter(Boolean)
    setError(errores.length ? `No se pudo cargar ${errores.join(' · ')}` : '')
    if (!lista.error) setTruncado(!!(lista.data as GuiasListado)?.truncado)
    if (!lista.error) setPendientes([...((lista.data as GuiasListado)?.filas ?? [])].sort((a, b) => (b.dias_sin_retorno ?? 0) - (a.dias_sin_retorno ?? 0)))
    if (!falt.error) setFaltantes(((falt.data ?? []) as GuiaFaltante[]).filter(r => r.missing?.length))
    setCargando(false)
  }, [supabase, desde, hasta])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargar() }, [cargar])

  const todas = useMemo(() => pendientes ?? [], [pendientes])
  const nVencidas = todas.filter(vencida).length
  const visibles = useMemo(() => vista === 'VENCIDAS' ? todas.filter(vencida) : vista === 'EN_PLAZO' ? todas.filter(g => !vencida(g)) : todas, [todas, vista])
  const pg = usePagination(visibles, 'guias-retorno-pendiente', (g, col) => COLS_PEND[col]?.v(g) ?? null)
  const listaFalt = useMemo(() => faltantes ?? [], [faltantes])
  const pgF = usePagination(listaFalt, 'guias-faltantes-servicio', (r, col) => COLS_FALT[col]?.v(r) ?? null)

  return <div className="space-y-3">
    <FilterToolbar compact label="Período del retorno pendiente">
      <FilterField inline label="Desde" className="w-52"><input type="date" value={desde} max={hasta} aria-describedby="ret-desde-ayuda" onChange={e => setDesde(e.target.value)} className={filterControl} /></FilterField>
      <FilterField inline label="Hasta" className="w-52"><input type="date" value={hasta} min={desde} max={limaHoy()} onChange={e => setHasta(e.target.value)} className={filterControl} /></FilterField>
      <button type="button" onClick={() => void cargar()} disabled={cargando} className="inline-flex h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50">
        <RefreshCw aria-hidden className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />Recargar</button>
      <div className="ml-auto"><InlineStatusBar label="Antigüedad del retorno (filtra la lista)" active={vista} loading={pendientes === null} onChange={k => setVista(k as typeof vista)} items={[
        { key: 'TODAS', label: 'Pendientes', count: todas.length, icon: <Undo2 />, tone: 'navy' },
        { key: 'VENCIDAS', label: `Vencidas (> ${RETORNO_DIAS_LIMITE} d)`, count: nVencidas, icon: <Undo2 />, tone: 'rose' },
        { key: 'EN_PLAZO', label: 'En plazo', count: todas.length - nVencidas, icon: <Undo2 />, tone: 'amber' },
      ]} /></div>
    </FilterToolbar>

    {!desde && <p id="ret-desde-ayuda" className="text-xs text-[#6B655F]">Sin fecha «Desde»: se muestran todas las guías pendientes hasta la fecha «Hasta».</p>}
    {truncado && <p role="status" className="rounded-jrm border border-[#E9C9A5] bg-[#FBEBD9] px-3 py-2 text-sm text-[#7A3F0D]">Se muestran las primeras {fmtEntero(todas.length)} guías pendientes (límite del listado): acote el período para ver el resto.</p>}
    {error && <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}

    <section aria-labelledby="ret-pend-h" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      <h2 id="ret-pend-h" className="border-b border-jrm-line px-3 py-2 text-sm font-bold text-[#1F1D1B]">Guías sin cargo de retorno <span className="font-normal text-[#6B655F]">· de mayor a menor antigüedad</span></h2>
      {pendientes === null ? <p role="status" className="flex justify-center p-8"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando…</span></p>
        : !visibles.length ? <p className="p-6 text-center text-sm text-[#6B655F]">No hay guías pendientes de retorno en el período.</p>
        : <>
          <div className="overflow-x-auto"><DataTable dense onSortChange={pg.onSortChange} className="min-w-[1100px] text-xs">
            <thead><tr>{COLS_PEND.map(c => <th key={c.h} scope="col" className={c.num ? 'text-right' : ''}>{c.h}</th>)}{canWrite && <th scope="col" className="text-right">Acciones</th>}</tr></thead>
            <tbody>{pg.pageRows.map(g => {
              const v = vencida(g)
              return <tr key={g.guia_key} className={`border-t border-[#EFECE8] align-top ${v ? 'bg-[#FDF3F2]' : ''}`}>
                <td className="p-2 text-right"><span className={`inline-block min-w-14 rounded-full px-2 py-0.5 text-center font-bold tabular-nums ${v ? 'bg-[#F9E3E1] text-[#8C1D18]' : 'bg-[#FBEBD9] text-[#7A3F0D]'}`}>{diasTexto(g.dias_sin_retorno) || '—'}</span>
                  {v && <span className="sr-only"> (vencida)</span>}</td>
                <td className="whitespace-nowrap p-2">{fechaPe(g.fecha)}</td>
                <td className="whitespace-nowrap p-2 font-semibold">{g.guia}</td>
                <td className="p-2">{g.ot || '—'}</td>
                <td className="max-w-56 p-2">{g.cliente || '—'}</td>
                <td className="max-w-48 p-2">{g.transportista || '—'}{g.modalidad && <span className="block text-[#6B655F]">{MODALIDAD_LABEL[g.modalidad]}</span>}</td>
                <td className="whitespace-nowrap p-2">{g.placa || '—'}</td>
                <td className="p-2">{g.conductor || '—'}</td>
                <td className="p-2">{g.distrito || g.region || '—'}</td>
                {canWrite && <td className="p-2 text-right"><button type="button" onClick={() => setRetorno([g])} aria-label={`Marcar retornada la guía ${g.guia}`}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-[#C9C4BE] bg-white px-2.5 font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]"><Undo2 aria-hidden className="h-3.5 w-3.5" />Retornada</button></td>}
              </tr>
            })}</tbody>
          </DataTable></div>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="guías" compact />
        </>}
    </section>

    <section aria-labelledby="falt-h" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      <h2 id="falt-h" className="border-b border-jrm-line px-3 py-2 text-sm font-bold text-[#1F1D1B]">Qué falta por servicio <span className="font-normal text-[#6B655F]">· según el cierre documentario de cada despacho</span></h2>
      {faltantes === null ? <p role="status" className="flex justify-center p-8"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando…</span></p>
        : !listaFalt.length ? <p className="p-6 text-center text-sm text-[#6B655F]">Ningún servicio del período tiene documentación pendiente.</p>
        : <>
          <div className="overflow-x-auto"><DataTable dense onSortChange={pgF.onSortChange} className="min-w-[900px] text-xs">
            <thead><tr>{COLS_FALT.map(c => <th key={c.h} scope="col">{c.h}</th>)}<th scope="col">Despacho</th></tr></thead>
            <tbody>{pgF.pageRows.map(r => <tr key={`${r.dispatch_id}-${r.request_id ?? ''}`} className="border-t border-[#EFECE8] align-top">
              <td className="whitespace-nowrap p-2">{fechaPe(r.fecha)}</td>
              <td className="p-2">{r.ot || '—'}</td>
              <td className="max-w-56 p-2">{r.cliente || '—'}</td>
              <td className="max-w-48 p-2">{r.guias.length ? r.guias.join(', ') : '—'}</td>
              <td className="p-2"><ul className="flex flex-wrap gap-1" aria-label="Documentos faltantes">{r.missing.map(m => <li key={m} className="rounded-full bg-[#FBEBD9] px-2 py-0.5 font-semibold text-[#7A3F0D]">{missingLabel(m)}</li>)}</ul></td>
              <td className="p-2"><StatusBadge tone={TONO_CIERRE[r.status] ?? 'neutral'}>{DOCUMENTARY_LABEL[r.status as DocumentaryStatus] ?? r.status}</StatusBadge></td>
              <td className="p-2"><Link href={`/torre-control?despacho=${r.dispatch_id}`} className="inline-flex items-center gap-1 font-semibold text-[#1F5C99] hover:underline">Abrir<ExternalLink aria-hidden className="h-3.5 w-3.5" /></Link></td>
            </tr>)}</tbody>
          </DataTable></div>
          <TablePagination total={pgF.total} page={pgF.page} pageSize={pgF.pageSize} onPageChange={pgF.setPage} onPageSizeChange={pgF.setPageSize} itemLabel="servicios" compact />
        </>}
    </section>

    {retorno && <GuiasRetornoModal guias={retorno} onClose={() => setRetorno(null)} onDone={() => { setRetorno(null); void cargar() }} />}
  </div>
}
