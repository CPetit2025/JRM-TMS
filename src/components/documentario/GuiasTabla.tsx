'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCheck, CheckCircle2, Clock, DatabaseZap, FileCheck2, FileSpreadsheet, Loader2, Percent, Plus, RefreshCw, Scale, Search, ShieldAlert,
  TriangleAlert, Undo2, X,
} from 'lucide-react'
import { toast } from 'sonner'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { KpiStatCard } from '@/components/ui/kpi-stat-card'
import { StatusBadge } from '@/components/ui/status-badge'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/caja'
import {
  MODALIDAD_LABEL, RETORNO_DIAS_LIMITE, RETORNO_LABEL, type GuiaDoc, type GuiaModalidad, type GuiasFiltros, type GuiasListado, type RetornoEstado,
} from '@/lib/documentario/guias-types'
import {
  ORIGEN_LABEL, ORIGEN_TONO, describirFiltros, diasTexto, exportarGuiasExcel, fechaPe, fmtEntero, fmtTn, inicioMes, limaHoy, retornoChip, rpcEscritura, tn, vencida,
} from '@/lib/documentario/guias-ui'
import { GuiasEditor } from './GuiasEditor'
import { GuiasRetornoModal } from './GuiasRetornoModal'

const OPCIONES_VACIAS: GuiasListado['opciones'] = { clientes: [], vendedores: [], transportistas: [], regiones: [] }
const filtrosIniciales = (): GuiasFiltros => ({ desde: inicioMes(), hasta: limaHoy() })

// Columnas (la 0 es la casilla de selección): título y valor para ordenar todas las filas, no solo la página
const COLS: { h: string; v: (g: GuiaDoc) => string | number | null; num?: boolean }[] = [
  { h: 'Fecha', v: g => g.fecha }, { h: 'Guía', v: g => g.guia }, { h: 'OT', v: g => Number(g.ot) || g.ot }, { h: 'Cliente', v: g => g.cliente },
  { h: 'Vendedor', v: g => g.vendedor }, { h: 'Transportista / modalidad', v: g => g.transportista }, { h: 'Placa', v: g => g.placa },
  { h: 'Conductor', v: g => g.conductor }, { h: 'Peso TN', v: g => g.peso_kg, num: true }, { h: 'Distrito / región', v: g => g.distrito || g.region },
  { h: 'Parih.', v: g => g.parihuelas, num: true }, { h: 'Tacos', v: g => g.tacos, num: true }, { h: 'Auditor', v: g => g.auditor },
  { h: 'Retorno', v: g => g.retorno_estado === 'PENDIENTE' ? 1000 + (g.dias_sin_retorno ?? 0) : g.retorno_estado === 'RETORNADA' ? 1 : 0 },
  { h: 'Origen', v: g => g.origen }, { h: 'Confirmada', v: g => g.confirmada_at },
]

/** Pestaña «Guías»: indicadores, filtros como el Excel, tabla densa con selección múltiple y acciones en lote. */
export function GuiasTabla({ canWrite, onVerIncidencias }: { canWrite: boolean; onVerIncidencias: () => void }) {
  const supabase = useMemo(() => createClient(), [])
  const [f, setF] = useState<GuiasFiltros>(filtrosIniciales)
  const [textoLibre, setTextoLibre] = useState('')
  const [datos, setDatos] = useState<GuiasListado | null>(null)
  const [opciones, setOpciones] = useState(OPCIONES_VACIAS)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [editar, setEditar] = useState<GuiaDoc | 'NUEVA' | null>(null)
  const [retorno, setRetorno] = useState<GuiaDoc[] | null>(null)
  const [ocupado, setOcupado] = useState<'confirmar' | 'sincronizar' | 'excel' | null>(null)
  const set = <K extends keyof GuiasFiltros>(k: K, v: GuiasFiltros[K]) => setF(p => ({ ...p, [k]: v || undefined }))

  // Búsqueda libre con pausa para no consultar en cada tecla
  useEffect(() => { const t = setTimeout(() => setF(p => ({ ...p, texto: textoLibre.trim() || undefined })), 350); return () => clearTimeout(t) }, [textoLibre])

  const consulta = useRef(0)
  const cargar = useCallback(async () => {
    const n = ++consulta.current
    setCargando(true)
    const { data, error: e } = await supabase.rpc('guias_doc_listar', { p_filtros: f })
    if (n !== consulta.current) return
    if (e) setError(`No se pudo cargar las guías: ${errorMessage(e)}`)
    else {
      const r = data as GuiasListado
      setError(''); setDatos(r)
      if (r?.opciones) setOpciones(r.opciones)
      // La selección solo conserva guías que siguen visibles
      setSel(prev => { const keys = new Set((r?.filas ?? []).map(g => g.guia_key)); return new Set([...prev].filter(k => keys.has(k))) })
    }
    setCargando(false)
  }, [supabase, f])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargar() }, [cargar])

  const filas = useMemo(() => datos?.filas ?? [], [datos])
  const s = datos?.resumen
  const pg = usePagination(filas, 'guias-documentarias', (g, col) => col === 0 ? null : COLS[col - 1]?.v(g) ?? null)
  const seleccionadas = filas.filter(g => sel.has(g.guia_key))
  const paginaKeys = pg.pageRows.map(g => g.guia_key)
  const todaPagina = paginaKeys.length > 0 && paginaKeys.every(k => sel.has(k))
  const alternar = (key: string) => setSel(p => { const n = new Set(p); if (n.has(key)) n.delete(key); else n.add(key); return n })
  const alternarPagina = () => setSel(p => { const n = new Set(p); paginaKeys.forEach(k => { if (todaPagina) n.delete(k); else n.add(k) }); return n })
  const activos = describirFiltros(f)
  const limpiar = () => { setF(filtrosIniciales()); setTextoLibre('') }

  const confirmar = async () => {
    const keys = seleccionadas.filter(g => !g.confirmada_at).map(g => g.guia_key)
    if (!keys.length) { toast.info('Las guías seleccionadas ya están confirmadas'); return }
    setOcupado('confirmar')
    try { const r = await rpcEscritura<{ confirmadas?: number }>(supabase, 'guias_doc_confirmar', { p_guia_keys: keys }); toast.success(`${r.confirmadas ?? keys.length} guía(s) confirmadas`); setSel(new Set()); void cargar() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo confirmar') } finally { setOcupado(null) }
  }
  const sincronizar = async () => {
    setOcupado('sincronizar')
    try {
      const r = await rpcEscritura<{ nuevas?: number; actualizadas?: number; retornadas?: number }>(supabase, 'guias_doc_sincronizar', f.desde ? { p_desde: f.desde } : {})
      toast.success(`ERP/TMS: ${r.nuevas ?? 0} nuevas · ${r.actualizadas ?? 0} actualizadas · ${r.retornadas ?? 0} retornadas`)
      void cargar()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo sincronizar') } finally { setOcupado(null) }
  }
  const exportar = async () => {
    setOcupado('excel')
    try {
      if (datos?.truncado) toast.warning(`El Excel incluye solo las primeras ${fmtEntero(filas.length)} guías: acote el período o los filtros para exportar todo.`)
      await exportarGuiasExcel(filas, s ?? null, f, !!datos?.truncado)
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo exportar') } finally { setOcupado(null) }
  }

  const boton = 'inline-flex h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50'
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-end gap-2">
      {canWrite && <button type="button" onClick={() => setEditar('NUEVA')} className="inline-flex h-10 items-center gap-2 rounded-md bg-jrm-navy px-3 text-sm font-semibold text-white hover:bg-jrm-navy-dark"><Plus aria-hidden className="h-4 w-4" />Nueva guía</button>}
      {canWrite && <button type="button" onClick={() => void sincronizar()} disabled={!!ocupado} className={boton} title="Trae guías nuevas y completa datos vacíos desde el ERP y el TMS (no cambia lo editado a mano)">
        {ocupado === 'sincronizar' ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <DatabaseZap aria-hidden className="h-4 w-4" />}Actualizar desde ERP/TMS</button>}
      <button type="button" onClick={() => void exportar()} disabled={!!ocupado || !filas.length} className={boton}>
        {ocupado === 'excel' ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <FileSpreadsheet aria-hidden className="h-4 w-4 text-[#3F7D3A]" />}Excel</button>
      <button type="button" onClick={() => void cargar()} disabled={cargando} className={boton}><RefreshCw aria-hidden className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />Recargar</button>
    </div>

    <section aria-label="Indicadores del período" className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
      <KpiStatCard label="Guías" value={fmtEntero(s?.guias)} icon={<FileCheck2 className="h-5 w-5" />} loading={cargando && !s} />
      <KpiStatCard label="Peso (TN)" value={fmtTn(s?.peso_tn, 1)} icon={<Scale className="h-5 w-5" />} tone="slate" loading={cargando && !s} />
      <KpiStatCard label="% retorno" value={s?.pct_retorno == null ? '—' : `${Math.round(s.pct_retorno)} %`} icon={<Percent className="h-5 w-5" />} tone="emerald" loading={cargando && !s} />
      <KpiStatCard label="Pendientes" value={fmtEntero(s?.pendientes)} icon={<Clock className="h-5 w-5" />} tone="amber" loading={cargando && !s}
        active={f.retorno === 'PENDIENTE'} onClick={() => set('retorno', f.retorno === 'PENDIENTE' ? undefined : 'PENDIENTE')} />
      <KpiStatCard label={`Vencidas (> ${RETORNO_DIAS_LIMITE} d)`} value={fmtEntero(s?.vencidas)} icon={<TriangleAlert className="h-5 w-5" />} tone="rose" loading={cargando && !s}
        active={f.retorno === 'VENCIDA'} onClick={() => set('retorno', f.retorno === 'VENCIDA' ? undefined : 'VENCIDA')} />
      <KpiStatCard label="Sin confirmar" value={fmtEntero(s?.sin_confirmar)} icon={<CheckCheck className="h-5 w-5" />} tone="violet" loading={cargando && !s}
        active={!!f.solo_sin_confirmar} onClick={() => set('solo_sin_confirmar', !f.solo_sin_confirmar)} />
      <KpiStatCard label="Incidencias abiertas" value={fmtEntero(s?.incidencias_abiertas)} icon={<ShieldAlert className="h-5 w-5" />} tone="rose" loading={cargando && !s} onClick={onVerIncidencias} />
    </section>

    <FilterToolbar label="Filtros de guías" onClear={activos.length ? limpiar : undefined}>
      <FilterField label="Buscar" className="min-w-52 flex-1 basis-56">
        <span className="relative block"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-[#8A847E]" />
          <input value={textoLibre} onChange={e => setTextoLibre(e.target.value)} placeholder="Guía, OT, cliente o placa" className={`${filterControl} pl-9`} /></span>
      </FilterField>
      <FilterField label="Desde" className="w-40"><input type="date" value={f.desde ?? ''} max={f.hasta} onChange={e => set('desde', e.target.value)} className={filterControl} /></FilterField>
      <FilterField label="Hasta" className="w-40"><input type="date" value={f.hasta ?? ''} min={f.desde} onChange={e => set('hasta', e.target.value)} className={filterControl} /></FilterField>
      <FilterField label="Cliente" className="w-56"><select value={f.cliente ?? ''} onChange={e => set('cliente', e.target.value)} className={filterControl}>
        <option value="">Todos</option>{opciones.clientes.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <FilterField label="Vendedor" className="w-44"><select value={f.vendedor ?? ''} onChange={e => set('vendedor', e.target.value)} className={filterControl}>
        <option value="">Todos</option>{opciones.vendedores.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <FilterField label="Transportista" className="w-52"><select value={f.transportista ?? ''} onChange={e => set('transportista', e.target.value)} className={filterControl}>
        <option value="">Todos</option>{opciones.transportistas.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <FilterField label="Modalidad" className="w-48"><select value={f.modalidad ?? ''} onChange={e => set('modalidad', e.target.value as GuiaModalidad)} className={filterControl}>
        <option value="">Todas</option>{(Object.keys(MODALIDAD_LABEL) as GuiaModalidad[]).map(m => <option key={m} value={m}>{MODALIDAD_LABEL[m]}</option>)}</select></FilterField>
      <FilterField label="Retorno" className="w-40"><select value={f.retorno ?? ''} onChange={e => set('retorno', e.target.value as RetornoEstado | 'VENCIDA')} className={filterControl}>
        <option value="">Todos</option>{(Object.keys(RETORNO_LABEL) as RetornoEstado[]).map(r => <option key={r} value={r}>{RETORNO_LABEL[r]}</option>)}
        <option value="VENCIDA">Vencida (&gt; {RETORNO_DIAS_LIMITE} días)</option></select></FilterField>
      <FilterField label="Región" className="w-40"><select value={f.region ?? ''} onChange={e => set('region', e.target.value)} className={filterControl}>
        <option value="">Todas</option>{opciones.regiones.map(v => <option key={v} value={v}>{v}</option>)}</select></FilterField>
      <label className="inline-flex h-10 items-center gap-2 text-sm text-[#45413D]"><input type="checkbox" checked={!!f.solo_sin_confirmar} onChange={e => set('solo_sin_confirmar', e.target.checked)} className="h-4 w-4" />Solo sin confirmar</label>
    </FilterToolbar>

    {canWrite && seleccionadas.length > 0 && <div role="region" aria-label="Acciones sobre la selección" className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-jrm border border-jrm-line bg-[#1F1D1B] px-3 py-2 text-sm text-white shadow-jrm-card">
      <span className="font-semibold" aria-live="polite">{seleccionadas.length} seleccionada(s)</span>
      <button type="button" onClick={() => void confirmar()} disabled={!!ocupado} className="inline-flex h-9 items-center gap-1.5 rounded-md bg-white px-3 font-semibold text-[#1F1D1B] hover:bg-[#EFECE8] disabled:opacity-50">
        {ocupado === 'confirmar' ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <CheckCircle2 aria-hidden className="h-4 w-4" />}Confirmar</button>
      <button type="button" onClick={() => setRetorno(seleccionadas)} className="inline-flex h-9 items-center gap-1.5 rounded-md bg-white px-3 font-semibold text-[#1F1D1B] hover:bg-[#EFECE8]"><Undo2 aria-hidden className="h-4 w-4" />Marcar retornada</button>
      <button type="button" onClick={() => setSel(new Set())} className="ml-auto inline-flex h-9 items-center gap-1 rounded-md px-2 text-white/80 hover:bg-white/10 hover:text-white"><X aria-hidden className="h-4 w-4" />Quitar selección</button>
    </div>}

    {error && <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {datos?.truncado && <p role="status" className="rounded-jrm border border-[#E9C9A5] bg-[#FBEBD9] px-3 py-2 text-sm text-[#7A3F0D]">Se muestran las primeras {fmtEntero(filas.length)} guías: acote el período o los filtros para ver el resto.</p>}

    <section aria-label="Guías" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      {cargando && !datos ? <p role="status" className="flex justify-center p-10"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando guías…</span></p>
        : !filas.length ? <p className="p-8 text-center text-sm text-[#6B655F]">{activos.length ? 'Ninguna guía con estos filtros.' : 'Sin guías en el período.'}</p>
        : <>
          <div className="overflow-x-auto"><DataTable dense onSortChange={pg.onSortChange} className="min-w-[1650px] text-xs">
            <caption className="sr-only">Guías de remisión y Notas de Despacho con su retorno. Pulse una fila para editarla.</caption>
            <thead><tr>
              <th scope="col" className="w-9">{canWrite && <input type="checkbox" aria-label="Seleccionar todas las guías de la página" checked={todaPagina} onChange={alternarPagina} className="h-4 w-4" />}</th>
              {COLS.map(c => <th key={c.h} scope="col" className={c.num ? 'text-right' : ''}>{c.h}</th>)}
            </tr></thead>
            <tbody>{pg.pageRows.map(g => {
              const chip = retornoChip(g), marcado = sel.has(g.guia_key)
              return <tr key={g.guia_key} onClick={() => setEditar(g)} className={`cursor-pointer border-t border-[#EFECE8] align-top hover:bg-[#FAF9F7] ${marcado ? 'bg-[#F3F6FA]' : ''} ${vencida(g) ? 'shadow-[inset_3px_0_0_#B3261E]' : ''}`}>
                <td className="p-2" onClick={e => e.stopPropagation()}>{canWrite && <input type="checkbox" aria-label={`Seleccionar ${g.guia}`} checked={marcado} onChange={() => alternar(g.guia_key)} className="h-4 w-4" />}</td>
                <td className="whitespace-nowrap p-2">{fechaPe(g.fecha)}</td>
                <td className="whitespace-nowrap p-2"><button type="button" onClick={e => { e.stopPropagation(); setEditar(g) }} className="font-semibold text-[#1F1D1B] underline-offset-2 hover:underline" aria-label={`Abrir guía ${g.guia}`}>{g.guia}</button>
                  {g.tipo === 'ND' && <span className="ml-1 rounded bg-[#EFECE8] px-1 text-[10px] font-semibold text-[#45413D]">ND</span>}</td>
                <td className="p-2 tabular-nums">{g.ot || '—'}</td>
                <td className="max-w-56 p-2">{g.cliente || '—'}</td>
                <td className="p-2">{g.vendedor || '—'}</td>
                <td className="max-w-52 p-2">{g.transportista || '—'}{g.modalidad && <span className="block text-[#6B655F]">{MODALIDAD_LABEL[g.modalidad]}</span>}</td>
                <td className="whitespace-nowrap p-2">{g.placa || '—'}</td>
                <td className="p-2">{g.conductor || '—'}</td>
                <td className="p-2 text-right tabular-nums">{fmtTn(tn(g.peso_kg))}</td>
                <td className="p-2">{g.distrito || '—'}{g.region && <span className="block text-[#6B655F]">{g.region}</span>}</td>
                <td className="p-2 text-right tabular-nums">{g.parihuelas ?? '—'}</td>
                <td className="p-2 text-right tabular-nums">{g.tacos ?? '—'}</td>
                <td className="p-2">{g.auditor || '—'}</td>
                <td className="whitespace-nowrap p-2"><StatusBadge tone={chip.tone}>{chip.label}</StatusBadge>
                  {g.retorno_estado === 'PENDIENTE' && g.dias_sin_retorno != null && <span className={`block pt-0.5 ${vencida(g) ? 'font-semibold text-[#8C1D18]' : 'text-[#6B655F]'}`}>{diasTexto(g.dias_sin_retorno)}</span>}
                  {g.retorno_estado === 'RETORNADA' && g.retorno_fecha && <span className="block pt-0.5 text-[#6B655F]">{fechaPe(g.retorno_fecha)}</span>}
                  {g.incidencias_abiertas > 0 && <span className="block pt-0.5 text-[#A85A1E]">{g.incidencias_abiertas} incidencia(s)</span>}</td>
                <td className="p-2"><span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${ORIGEN_TONO[g.origen]}`}>{ORIGEN_LABEL[g.origen]}</span>
                  {g.editados.length > 0 && <span className="block pt-0.5 text-[10px] text-[#7A3F0D]" title={`Editado a mano: ${g.editados.join(', ')}`}>editada</span>}</td>
                <td className="p-2">{g.confirmada_at ? <span className="inline-flex items-center gap-1 text-[#2D5229]"><CheckCircle2 aria-hidden className="h-3.5 w-3.5" />Sí</span> : <span className="text-[#6B655F]">No</span>}</td>
              </tr>
            })}</tbody>
          </DataTable></div>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="guías" compact />
        </>}
    </section>

    {editar && <GuiasEditor guia={editar === 'NUEVA' ? null : editar} opciones={opciones} canWrite={canWrite}
      existe={key => filas.some(g => g.guia_key === key)} onClose={() => setEditar(null)}
      onSaved={() => { setEditar(null); void cargar() }} onChanged={() => void cargar()}
      onRetorno={g => setRetorno([g])} />}
    {retorno && <GuiasRetornoModal guias={retorno} onClose={() => setRetorno(null)} onDone={() => { setRetorno(null); setEditar(null); setSel(new Set()); void cargar() }} />}
  </div>
}
