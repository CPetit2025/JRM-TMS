'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Cut } from '@/components/ui/cut'
import { toast } from 'sonner'
import { Download, Loader2, Scale, Search } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { usePermissions } from '@/hooks/usePermissions'
import { ChartCard, ErrorBlock, KpiCard, LoadingBlock } from '@/components/apt/ui'
import { Table, td, tdNum, th } from '@/components/inventario/parts'
import { fmtN } from '@/lib/inventario/format'
import { exportAptXlsx } from '@/lib/apt/export'

// Pesos de productos: las líneas del ERP en unidades que llegan sin peso no suman toneladas. El sistema completa el
// peso por unidad con la mejor fuente (manual › maestro › historial del ERP › estimado de pernería); aquí se ve qué
// productos siguen sin peso, cuáles usan un peso completado y se registra el peso real una sola vez por producto.
type Estado = 'SIN_PESO' | 'MANUAL' | 'MAESTRO' | 'HISTORIAL' | 'SIMILAR' | 'ESTIMADO'
type Fuente = 'apt' | 'todas' | 'contrato'
const FUENTE: Record<Fuente, string> = { apt: 'Inventario APT (647 · 540 · ST)', todas: 'Inventario, todas las bodegas', contrato: 'Contrato vigente del ERP' }
type Fila = {
  producto: string; glosa: string | null; familia: string | null; unidad: string | null
  lineas: number; sin_peso: number; ots: number; ultima: string | null; estado: Estado
  peso_usado: number | null; manual: number | null; nota: string | null; registrado_at: string | null; estimado: number | null
}
type Familia = { familia: string; productos: number; sin_peso: number; lineas: number }
type Respuesta = { familias: Familia[]; resumen: { productos: number; lineas: number; sin_peso: number; por_estado: Partial<Record<Estado, number>> }; filas: Fila[] }

const ESTADO: Record<Estado, { label: string; cls: string; ayuda: string }> = {
  SIN_PESO: { label: 'Sin peso', cls: 'bg-red-50 text-red-700 border-red-200', ayuda: 'Ninguna fuente: registre el peso por unidad' },
  MANUAL: { label: 'Manual', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', ayuda: 'Peso registrado en esta pantalla' },
  MAESTRO: { label: 'Maestro', cls: 'bg-slate-50 text-slate-700 border-slate-200', ayuda: 'Catálogo de SKU o contrato del ERP' },
  HISTORIAL: { label: 'Historial', cls: 'bg-blue-50 text-blue-700 border-blue-200', ayuda: 'Mediana del peso que el ERP dio al producto en otras líneas' },
  SIMILAR: { label: 'Similar', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200', ayuda: 'kg/m del mismo perfil o panel con otro largo, por su largo' },
  ESTIMADO: { label: 'Estimado', cls: 'bg-amber-50 text-amber-800 border-amber-200', ayuda: 'Calculado desde la descripción: pernería (diámetro × largo) o perfil de acero por geometría' },
}
const kg = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Number(v).toLocaleString('es-PE', { maximumFractionDigits: 4 })} kg`)

export function PesosProductos() {
  const supabase = useMemo(() => createClient(), [])
  const { role, hasAccess } = usePermissions()
  const puedeEditar = role === 'admin' || role === 'jefe de distribución' || hasAccess('apt-carga')
  const [q, setQ] = useState('')
  const [buscar, setBuscar] = useState('')
  const [estado, setEstado] = useState<Estado | ''>('SIN_PESO')
  const [fuente, setFuente] = useState<Fuente>('apt')
  const [familia, setFamilia] = useState('')
  const [data, setData] = useState<Respuesta | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [edit, setEdit] = useState<{ producto: string; peso: string; nota: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // Cada consulta lleva un número: solo se aplica la última (un filtro nuevo no lo pisa una respuesta vieja).
  const pedido = useRef(0)
  type Resultado = Awaited<ReturnType<typeof consultar>>
  const consultar = useCallback(() => supabase.rpc('pesos_productos', { p_q: buscar || null, p_estado: estado || null, p_fuente: fuente, p_familia: familia || null }),
    [supabase, buscar, estado, fuente, familia])
  const aplicar = useCallback((n: number, { data: d, error: e }: Resultado) => {
    if (n !== pedido.current) return
    setLoading(false)
    if (e) { setError(e.code === '42501' ? 'No tiene acceso al inventario.' : 'No se pudo consultar: ' + e.message); setData(null); return }
    setError(''); setData(d as Respuesta)
  }, [])
  const cargar = useCallback(async () => {
    const n = ++pedido.current
    setLoading(true)
    aplicar(n, await consultar())
  }, [consultar, aplicar])

  useEffect(() => {
    const contador = pedido
    const n = ++contador.current
    consultar().then(r => aplicar(n, r))
    return () => { contador.current++ }   // al desmontar o cambiar el filtro, la respuesta pendiente ya no se aplica
  }, [consultar, aplicar])

  const cambiarEstado = (e: Estado | '') => { setLoading(true); setEstado(e) }
  const cambiarFamilia = (f: string) => { if (f !== familia) { setLoading(true); setFamilia(f) } }

  const guardar = async (quitar = false) => {
    if (!edit || busy) return
    const peso = quitar ? null : Number(edit.peso.replace(',', '.'))
    if (!quitar && (!Number.isFinite(peso) || (peso as number) <= 0)) return void toast.error('Escriba el peso por unidad en kg (mayor que 0)')
    setBusy(true)
    const { data: r, error: e } = await supabase.rpc('pesos_producto_guardar', { p_producto: edit.producto, p_peso: peso, p_nota: edit.nota || null })
    setBusy(false)
    if (e || !r?.success) return void toast.error(e?.message || r?.error || 'No se pudo guardar')
    const res = r.resultado || {}
    toast.success(`${quitar ? 'Peso manual quitado' : 'Peso guardado'}: ${fmtN((res.inv || 0) + (res.apt || 0) + (res.corregidas || 0) + (res.quitadas || 0))} líneas actualizadas. Los reportes se recalculan en unos minutos.`)
    setEdit(null)
    void cargar()
  }

  const exportar = () => {
    const filas = data?.filas || []
    const sufijo = familia ? `-${familia.replace(/[^A-Za-z0-9]+/g, '_')}` : ''
    exportAptXlsx(`pesos-productos${sufijo}-${new Date().toISOString().slice(0, 10)}`, {
      Productos: filas.map(f => ({
        'Código': f.producto, 'Descripción': f.glosa, 'Familia': f.familia, 'Unidad': f.unidad,
        'Líneas': f.lineas, 'Líneas sin peso': f.sin_peso, 'OT': f.ots, 'Último movimiento': f.ultima,
        'Estado': ESTADO[f.estado]?.label || f.estado, 'Peso usado (kg/und)': f.peso_usado, 'Peso manual (kg/und)': f.manual,
        'Estimado (kg/und)': f.estimado, 'Peso real ERP (kg/und)': null,
      })),
    })
  }

  // Mientras carga una consulta nueva, data conserva la anterior: el selector de familias no se vacía
  const familias: Familia[] = data?.familias ?? []
  const r = data?.resumen
  const pe = r?.por_estado || {}

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <KpiCard label="Sin peso" value={fmtN(pe.SIN_PESO ?? 0)} unit="productos" tone="crit" icon={<Scale size={16} />}
          hint={`${fmtN(r?.sin_peso ?? 0)} líneas no suman toneladas`} onClick={() => cambiarEstado('SIN_PESO')} active={estado === 'SIN_PESO'} />
        <KpiCard label="Estimado" value={fmtN(pe.ESTIMADO ?? 0)} unit="productos" tone="warn" hint={ESTADO.ESTIMADO.ayuda}
          onClick={() => cambiarEstado('ESTIMADO')} active={estado === 'ESTIMADO'} />
        <KpiCard label="Historial / similar" value={fmtN((pe.HISTORIAL ?? 0) + (pe.SIMILAR ?? 0))} unit="productos" tone="navy" hint={ESTADO.HISTORIAL.ayuda}
          onClick={() => cambiarEstado('HISTORIAL')} active={estado === 'HISTORIAL'} />
        <KpiCard label="Manual" value={fmtN(pe.MANUAL ?? 0)} unit="productos" tone="ok" hint={ESTADO.MANUAL.ayuda}
          onClick={() => cambiarEstado('MANUAL')} active={estado === 'MANUAL'} />
        <KpiCard label="Todos" value={fmtN(r?.productos ?? 0)} unit="productos" hint="Sin peso o con peso completado"
          onClick={() => cambiarEstado('')} active={estado === ''} />
      </div>

      <ChartCard title="Pesos de productos" subtitle="Ordenado por líneas sin peso. El peso registrado aquí vale para todas las líneas del producto y reemplaza al historial o al estimado; si el ERP trae su propio peso, ese manda."
        actions={<button type="button" onClick={exportar} disabled={!data?.filas.length}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          <Download size={14} /> Excel para el ERP</button>}>
        <form className="mb-3 flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (q.trim() !== buscar) { setLoading(true); setBuscar(q.trim()) } }}>
          <label className="relative">
            <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Código o descripción" aria-label="Buscar producto"
              className="min-h-9 w-64 rounded-lg border border-slate-300 pl-7 pr-2 text-sm" />
          </label>
          <button type="submit" className="min-h-9 rounded-lg bg-[#1F1D1B] px-3 text-xs font-semibold text-white">Buscar</button>
          <select value={fuente} onChange={e => { setLoading(true); setFuente(e.target.value as Fuente) }} aria-label="Líneas a revisar"
            className="min-h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm">
            {(Object.keys(FUENTE) as Fuente[]).map(k => <option key={k} value={k}>{FUENTE[k]}</option>)}
          </select>
          <select value={familia} onChange={e => cambiarFamilia(e.target.value)} aria-label="Familia"
            className="min-h-9 max-w-80 rounded-lg border border-slate-300 bg-white px-2 text-sm">
            <option value="">Todas las familias</option>
            {familias.map(f => <option key={f.familia} value={f.familia}>
              {f.familia} · {fmtN(f.productos)} prod.{f.sin_peso ? ` · ${fmtN(f.sin_peso)} líneas sin peso` : ''}</option>)}
            {familia && !familias.some(f => f.familia === familia) && <option value={familia}>{familia}</option>}
          </select>
          {familia && <button type="button" onClick={() => cambiarFamilia('')} className="min-h-9 rounded-lg px-2 text-xs font-semibold text-slate-600 hover:underline">Quitar familia</button>}
          {!puedeEditar && <span className="text-xs text-slate-500">Solo consulta: registrar pesos requiere el permiso de carga del ERP (apt-carga).</span>}
        </form>

        {loading ? <LoadingBlock className="h-40" /> : error ? <ErrorBlock message={error} onRetry={() => void cargar()} /> : (
          <Table empty={!data?.filas.length} head={<tr>
            <th className={th}>Código</th><th className={th}>Glosa</th><th className={th}>Unidad</th><th className={th}>Familia</th><th className={`${th} text-right`}>Sin peso</th>
            <th className={`${th} text-right`}>Líneas</th><th className={`${th} text-right`}>OT</th><th className={th}>Estado</th>
            <th className={`${th} text-right`}>Peso usado</th><th className={`${th} text-right`}>Estimado</th><th className={th}>Acción</th></tr>}>
            {(data?.filas || []).map(f => (
              <tr key={f.producto} className="hover:bg-slate-50">
                <td className={td}><span className="font-mono text-[11px] text-slate-600">{f.producto}</span></td><td className={td}><Cut max="max-w-96" className="font-semibold text-slate-800">{f.glosa || '—'}</Cut></td><td className={td}>{f.unidad || '—'}</td>
                <td className={td}>{f.familia
                  ? <button type="button" onClick={() => cambiarFamilia(f.familia!)} title="Ver solo esta familia" className="text-left hover:underline">{f.familia}</button>
                  : '—'}</td>
                <td className={`${tdNum} ${f.sin_peso ? 'font-bold text-red-700' : ''}`}>{fmtN(f.sin_peso)}</td>
                <td className={tdNum}>{fmtN(f.lineas)}</td>
                <td className={tdNum}>{fmtN(f.ots)}</td>
                <td className={td}><span title={ESTADO[f.estado]?.ayuda} className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-semibold ${ESTADO[f.estado]?.cls || ''}`}>{ESTADO[f.estado]?.label || f.estado}</span></td>
                <td className={tdNum}>{kg(f.manual ?? f.peso_usado)}</td><td className={`${tdNum} text-amber-700`}>{f.estado === 'SIN_PESO' && f.estimado ? kg(f.estimado) : '—'}</td>
                <td className={td}>
                  {puedeEditar && (edit?.producto === f.producto ? (
                    <div className="flex min-w-56 flex-col gap-1 whitespace-normal">
                      <input autoFocus inputMode="decimal" value={edit.peso} onChange={e => setEdit({ ...edit, peso: e.target.value })} placeholder="kg por unidad"
                        aria-label={`Peso por unidad de ${f.producto}`} className="min-h-8 rounded border border-slate-300 px-2 text-sm"
                        onKeyDown={e => { if (e.key === 'Enter') void guardar(); if (e.key === 'Escape') setEdit(null) }} />
                      {f.unidad?.toUpperCase() === 'CIEN' && <p className="text-[11px] font-semibold text-amber-700">Se mueve por ciento: escriba el peso de UNA unidad (el sistema multiplica por 100).</p>}
                      <input value={edit.nota} onChange={e => setEdit({ ...edit, nota: e.target.value })} placeholder="Fuente (balanza, ficha técnica…)" aria-label="Nota"
                        className="min-h-8 rounded border border-slate-300 px-2 text-xs" />
                      <div className="flex gap-1">
                        <button type="button" disabled={busy} onClick={() => void guardar()} className="inline-flex min-h-8 items-center gap-1 rounded bg-[#1F1D1B] px-2 text-xs font-semibold text-white disabled:opacity-50">
                          {busy && <Loader2 size={12} className="animate-spin" />}Guardar</button>
                        {f.manual !== null && <button type="button" disabled={busy} onClick={() => void guardar(true)} className="min-h-8 rounded border border-slate-300 px-2 text-xs">Quitar manual</button>}
                        <button type="button" disabled={busy} onClick={() => setEdit(null)} className="min-h-8 rounded px-2 text-xs text-slate-500">Cancelar</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setEdit({ producto: f.producto, peso: String(f.manual ?? f.peso_usado ?? f.estimado ?? ''), nota: f.nota || '' })}
                      className="min-h-8 rounded border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      {f.manual !== null ? 'Editar peso' : 'Registrar peso'}</button>
                  ))}
                </td>
              </tr>
            ))}
          </Table>
        )}
        {(data?.filas.length ?? 0) >= 500 && <p className="mt-2 text-xs text-slate-500">Se muestran los 500 productos de mayor impacto; use la búsqueda para el resto.</p>}
      </ChartCard>
    </div>
  )
}
