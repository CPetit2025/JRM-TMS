'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cut } from '@/components/ui/cut'
import Link from 'next/link'
import { toast } from 'sonner'
import { Check, Loader2, Scale } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { ErrorBlock, LoadingBlock } from '@/components/apt/ui'
import { Table, td, tdNum, th } from '@/components/inventario/parts'
import { createClient } from '@/lib/supabase/client'
import { fmtN, fmtQty } from '@/lib/inventario/format'

// Ítems del contrato de una OT que llegan del ERP sin peso (no suman al «Contratado»). Desde Contratos / OT se registra
// el peso por unidad de cada producto sin salir de la pantalla: pesos_producto_guardar lo guarda una vez por producto
// (vale para todas sus líneas: contrato, inventario y APT), igual que en «Pesos de productos».
type Producto = {
  producto: string | null; glosa: string | null; familia: string | null; unidad: string; lineas: number; cantidad: number
  documentos: string | null; por_unidad: boolean; manual: number | null; nota: string | null; sugerido: number | null; sugerido_origen: string | null
}
type Respuesta = { success: boolean; ot: string; puede_editar: boolean; lineas: number; productos: Producto[] }
type Fila = { peso: string; nota: string; estado: 'listo' | 'guardando' | 'guardado'; lineas?: number }

const UNIDAD_PIEZA = 'UND · UNID · CIEN'

export function PesosOtModal({ ot, cliente, onClose, onGuardado }: {
  ot: string; cliente?: string | null; onClose: () => void; onGuardado: () => void
}) {
  const supabase = useMemo(() => createClient(), [])
  const [data, setData] = useState<Respuesta | null>(null)
  const [error, setError] = useState('')
  const [filas, setFilas] = useState<Record<string, Fila>>({})
  const [cambios, setCambios] = useState(0)

  const consultar = useCallback(() => supabase.rpc('pesos_ot_sin_peso', { p_ot: ot }), [supabase, ot])
  const aplicar = useCallback(({ data: d, error: e }: Awaited<ReturnType<typeof consultar>>) => {
    if (e) { setError(e.code === '42501' ? 'No tiene acceso al inventario.' : 'No se pudo consultar: ' + e.message); return }
    setError(''); setData(d as Respuesta)
  }, [])
  useEffect(() => {
    let vigente = true
    consultar().then(r => { if (vigente) aplicar(r) })
    return () => { vigente = false }
  }, [consultar, aplicar])
  const cargar = async () => { setError(''); aplicar(await consultar()) }

  const fila = (p: Producto): Fila => filas[p.producto ?? ''] ?? { peso: p.manual !== null ? String(p.manual) : '', nota: p.nota ?? '', estado: 'listo' }
  const editar = (p: Producto, cambio: Partial<Fila>) => setFilas(f => ({ ...f, [p.producto ?? '']: { ...fila(p), ...cambio } }))

  const guardar = async (p: Producto) => {
    const f = fila(p)
    if (!p.producto || f.estado === 'guardando') return
    const peso = Number(f.peso.replace(',', '.'))
    if (!Number.isFinite(peso) || peso <= 0) return void toast.error(`Escriba el peso por unidad en kg de ${p.producto} (mayor que 0)`)
    editar(p, { estado: 'guardando' })
    const { data: r, error: e } = await supabase.rpc('pesos_producto_guardar', { p_producto: p.producto, p_peso: peso, p_nota: f.nota.trim() || null })
    if (e || !r?.success) { editar(p, { estado: 'listo' }); return void toast.error(e?.message || r?.error || 'No se pudo guardar') }
    const res = r.resultado || {}
    const n = (res.contrato || 0) + (res.contrato_cambios || 0) + (res.inv || 0) + (res.apt || 0) + (res.corregidas || 0)
    editar(p, { estado: 'guardado', lineas: n })
    setCambios(c => c + 1)
    toast.success(`Peso de ${p.producto} guardado: ${fmtN(n)} líneas actualizadas (contrato, inventario y APT).`)
  }

  // Al cerrar, si se guardó algo, la lista vuelve a leer el contratado (el aviso «líneas sin peso» baja)
  const cerrar = () => { if (cambios) onGuardado(); onClose() }
  const productos = data?.productos ?? []
  const guardados = productos.filter(p => fila(p).estado === 'guardado').length
  const noPieza = productos.filter(p => !p.por_unidad).length

  return (
    <Modal isOpen onClose={cerrar} title={`Ítems sin peso · OT ${ot}`} maxWidth="max-w-[min(96vw,1250px)]"
      footer={<div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/apt/pesos" className="text-xs font-semibold text-slate-600 underline">Ir a «Pesos de productos» (todos los productos)</Link>
        <button type="button" onClick={cerrar} className="min-h-9 rounded-lg bg-[#1F1D1B] px-4 text-sm font-semibold text-white">Listo</button>
      </div>}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <Scale className="mt-0.5 h-4 w-4 shrink-0" />
          <p><b>OT {ot}{cliente ? ` · ${cliente}` : ''}</b>: {data ? `${fmtN(data.lineas)} líneas del contrato vigente del ERP sin peso, en ${fmtN(productos.length)} productos` : 'cargando…'}.
            No suman al contratado en toneladas. Registre el <b>peso por unidad en kg</b>: vale para todas las líneas del producto (esta y otras OT, inventario y APT).
            Si el ERP luego trae su propio peso, manda el del ERP.{guardados ? <> · <b>{fmtN(guardados)} guardados</b>.</> : null}</p>
        </div>
        {!data && !error && <LoadingBlock label="Buscando ítems sin peso…" />}
        {error && <ErrorBlock message={error} onRetry={() => void cargar()} />}
        {data && !data.puede_editar && <p className="text-xs text-slate-500">Solo consulta: registrar pesos requiere el permiso de carga del ERP (apt-carga), Administrador o Jefe de Distribución.</p>}
        {data && <Table empty={!productos.length} head={<tr>
          <th className={th}>Código</th><th className={th}>Glosa</th><th className={th}>Documentos</th><th className={th}>Familia</th><th className={th}>Unidad</th>
          <th className={`${th} text-right`}>Cant. contratada</th><th className={`${th} text-right`}>Líneas</th><th className={th}>Peso por unidad (kg)</th></tr>}>
          {productos.map(p => {
            const f = fila(p)
            const k = `${p.producto}|${p.unidad}`
            return <tr key={k} className={f.estado === 'guardado' ? 'bg-emerald-50/60' : 'hover:bg-slate-50'}>
              <td className={td}><span className="font-mono text-[11px] text-slate-600">{p.producto ?? 'Sin código'}</span></td>
              <td className={td}><Cut max="max-w-72" className="font-semibold text-slate-800">{p.glosa || '—'}</Cut></td><td className={td}><Cut max="max-w-40">{p.documentos || '—'}</Cut></td>
              <td className={td}>{p.familia || '—'}</td>
              <td className={td}>{p.unidad}</td>
              <td className={tdNum}>{fmtQty(p.cantidad)}</td>
              <td className={tdNum}>{fmtN(p.lineas)}</td>
              <td className={`${td} min-w-72 whitespace-normal`}>
                {f.estado === 'guardado'
                  ? <p className="flex items-center gap-1 font-semibold text-emerald-700"><Check className="h-4 w-4" /> {f.peso} kg/und · {fmtN(f.lineas ?? 0)} líneas actualizadas</p>
                  : !p.producto || !p.por_unidad
                    ? <Cut max="max-w-72" className="text-[11px] text-slate-500">{!p.producto ? 'Línea sin código de producto: corríjala en el ERP.' : `Unidad ${p.unidad}: el peso por unidad solo se completa en ${UNIDAD_PIEZA}. Corrija el peso en el ERP.`}</Cut>
                    : data.puede_editar
                      ? <form className="flex flex-col gap-1" onSubmit={e => { e.preventDefault(); void guardar(p) }}>
                          <div className="flex gap-1">
                            <input inputMode="decimal" value={f.peso} onChange={e => editar(p, { peso: e.target.value })} placeholder={p.sugerido ? `sugerido ${fmtQty(p.sugerido)}` : 'kg por unidad'}
                              aria-label={`Peso por unidad en kg de ${p.producto}`} className="min-h-8 w-32 rounded border border-slate-300 px-2 text-sm" />
                            <input value={f.nota} onChange={e => editar(p, { nota: e.target.value })} placeholder="Fuente (ficha, balanza…)" aria-label={`Fuente del peso de ${p.producto}`}
                              className="min-h-8 min-w-0 flex-1 rounded border border-slate-300 px-2 text-xs" />
                            <button type="submit" disabled={f.estado === 'guardando'} className="inline-flex min-h-8 items-center gap-1 rounded bg-[#1F1D1B] px-2 text-xs font-semibold text-white disabled:opacity-50">
                              {f.estado === 'guardando' && <Loader2 className="h-3 w-3 animate-spin" />}Guardar</button>
                          </div>
                          {p.unidad === 'CIEN' && <p className="text-[11px] font-semibold text-amber-700">Se mueve por ciento: escriba el peso de UNA unidad (el sistema multiplica por 100).</p>}
                          {p.sugerido !== null && <p className="text-[11px] text-slate-500">Sugerido ({(p.sugerido_origen ?? '').toLowerCase()}): {fmtQty(p.sugerido)} kg</p>}
                        </form>
                      : <p className="text-[11px] text-slate-500">Sin permiso para registrar.</p>}
              </td>
            </tr>
          })}
        </Table>}
        {noPieza > 0 && <p className="text-[11px] text-slate-500">{fmtN(noPieza)} producto(s) en otra unidad (rollo, galón, metro…): su peso se corrige en el ERP.</p>}
      </div>
    </Modal>
  )
}
