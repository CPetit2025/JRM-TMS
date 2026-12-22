'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Mail, RefreshCw, Search, Settings } from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { Modal } from '@/components/ui/modal'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { fechaHoraPe, rpcEscritura } from '@/lib/documentario/guias-ui'

// Envío automático de Guía + Packing List (docs/onprem/correo-documentos.md)
type Modo = 'APAGADO' | 'SIMULACION' | 'PILOTO' | 'ACTIVO'
type Estado = 'PENDIENTE' | 'ENVIANDO' | 'ENVIADO' | 'SIMULADO' | 'ERROR' | 'SIN_DESTINATARIO'
type Envio = {
  id: string; tipo: 'DOCUMENTOS' | 'RESUMEN'; modo: Modo; estado: Estado; actualizado: boolean; manual: boolean; para: string[]; copia: string[]; reales: string[]; error: string | null
  intentos: number; created_at: string; enviado_at: string | null; dispatch_id: string | null; ot: string | null; cliente: string | null; servicio: string | null; guias: string[] | null; filas: number | null
}
type Config = { piloto_correo: string | null; responder_a: string | null; copia_correos: string[]; defecto_correos: string[]; resumen_correos: string[]; resumen_hora: number; remitente: string }
type OtFila = { ot: string; cliente: string | null; ultima: string; servicios: number; asignados: string[]; correos: string[] }
type Usuario = { id: string; nombre: string; correo: string; rol: string | null }
type Panel = { success: boolean; error?: string; admin: boolean; modo: Modo; config: Config | null; usados_24h: number; tope: number; envios: Envio[]; ots: OtFila[] | null; usuarios: Usuario[] | null }

const MODO: Record<Modo, { label: string; tone: StatusTone; texto: string }> = {
  APAGADO: { label: 'Apagado', tone: 'neutral', texto: 'No se arma ni se envía ningún correo.' },
  SIMULACION: { label: 'Simulación', tone: 'info', texto: 'Se arman los correos y los PDF en el servidor, pero no sale ninguno.' },
  PILOTO: { label: 'Piloto', tone: 'warning', texto: 'Todos los correos llegan solo al correo del piloto, con el aviso de a quién irían.' },
  ACTIVO: { label: 'Activo', tone: 'success', texto: 'Los correos salen a los responsables de cada OT.' },
}
const ESTADO: Record<Estado, { label: string; tone: StatusTone }> = {
  PENDIENTE: { label: 'En cola', tone: 'info' }, ENVIANDO: { label: 'Enviando', tone: 'info' }, ENVIADO: { label: 'Enviado', tone: 'success' },
  SIMULADO: { label: 'Simulado', tone: 'neutral' }, ERROR: { label: 'Error', tone: 'danger' }, SIN_DESTINATARIO: { label: 'Sin destinatario', tone: 'warning' },
}
const COLS: { h: string; v: (e: Envio) => string | number | null }[] = [
  { h: 'Fecha', v: e => e.created_at }, { h: 'OT', v: e => e.ot }, { h: 'Cliente', v: e => e.cliente }, { h: 'Servicio', v: e => e.servicio }, { h: 'Guía', v: e => (e.guias ?? []).join(', ') },
  { h: 'Destinatarios', v: e => [...e.para, ...e.copia].join(', ') }, { h: 'Estado', v: e => ESTADO[e.estado].label },
]
const btn = 'inline-flex min-h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50'
const primario = 'inline-flex min-h-10 items-center gap-2 rounded-md bg-jrm-navy px-3 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50'
const campo = 'mt-1 block h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'
const norm = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const lista = (t: string) => t.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean)

export function GuiasEnvios() {
  const supabase = useMemo(() => createClient(), [])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [error, setError] = useState('')
  const [cargando, setCargando] = useState(true)
  const [buscar, setBuscar] = useState('')
  const [estado, setEstado] = useState<Estado | ''>('')
  const [configurar, setConfigurar] = useState(false)
  const [asignar, setAsignar] = useState<OtFila | null>(null)
  const consulta = useRef(0)

  const cargar = useCallback(async () => {
    const n = ++consulta.current
    setCargando(true)
    const { data, error: e } = await supabase.rpc('correo_doc_panel', { p_dias: 60 })
    if (n !== consulta.current) return
    const p = data as Panel | null
    if (e || !p?.success) setError(e?.message || p?.error || 'No se pudo consultar los envíos'); else { setPanel(p); setError('') }
    setCargando(false)
  }, [supabase])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void cargar() }, [cargar])

  const visibles = useMemo(() => {
    const q = norm(buscar.trim())
    return (panel?.envios ?? []).filter(e => (!estado || e.estado === estado) && (!q || [e.ot, e.cliente, e.servicio, ...(e.guias ?? []), ...e.para].some(v => norm(v).includes(q))))
  }, [panel, buscar, estado])
  const pg = usePagination(visibles, 'guias-envios', (e, col) => COLS[col]?.v(e) ?? null)
  const sinResponsable = (panel?.ots ?? []).filter(o => !o.correos.length).length

  if (!panel) return error ? <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>
    : <p role="status" className="flex justify-center p-8"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando…</span></p>
  const m = MODO[panel.modo]

  return <div className="space-y-3">
    <section aria-label="Estado del envío automático" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-jrm border border-jrm-line bg-jrm-surface p-3 text-sm shadow-jrm-card">
      <span className="flex items-center gap-2 font-semibold text-[#1F1D1B]"><Mail aria-hidden className="h-4 w-4" />Envío automático <StatusBadge tone={m.tone}>{m.label}</StatusBadge></span>
      <span className="min-w-60 flex-1 text-[#5E5954]">{m.texto} Un despacho entra cuando su guía está validada y el Packing List cargado.</span>
      <span className="text-[#5E5954]">Últimas 24 h: <b className="text-[#1F1D1B]">{panel.usados_24h}</b> de {panel.tope}</span>
      {panel.admin && <button type="button" onClick={() => setConfigurar(true)} className={btn}><Settings aria-hidden className="h-4 w-4" />Configurar</button>}
    </section>

    {error && <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}

    <FilterToolbar label="Filtros de envíos" onClear={buscar || estado ? () => { setBuscar(''); setEstado('') } : undefined}>
      <FilterField label="Buscar" className="min-w-52 flex-1 basis-56">
        <span className="relative block"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-[#8A847E]" />
          <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="OT, cliente, servicio, guía o correo" className={`${filterControl} pl-9`} /></span></FilterField>
      <FilterField label="Estado" className="w-44"><select value={estado} onChange={e => setEstado(e.target.value as Estado | '')} className={filterControl}>
        <option value="">Todos</option>{(Object.keys(ESTADO) as Estado[]).map(k => <option key={k} value={k}>{ESTADO[k].label}</option>)}</select></FilterField>
      <button type="button" onClick={() => void cargar()} disabled={cargando} className={btn}><RefreshCw aria-hidden className={`h-4 w-4 ${cargando ? 'animate-spin' : ''}`} />Recargar</button>
    </FilterToolbar>

    <section aria-label="Correos" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      {!visibles.length ? <p className="p-6 text-center text-sm text-[#6B655F]">Sin envíos con estos filtros.</p> : <>
        <div className="overflow-x-auto"><DataTable dense onSortChange={pg.onSortChange} className="min-w-[1000px] text-xs">
          <thead><tr>{COLS.map(c => <th key={c.h} scope="col">{c.h}</th>)}</tr></thead>
          <tbody>{pg.pageRows.map(e => <tr key={e.id} className="border-t border-[#EFECE8] align-top">
            <td className="whitespace-nowrap p-2">{fechaHoraPe(e.enviado_at ?? e.created_at)}</td>
            {e.tipo === 'RESUMEN' ? <td colSpan={4} className="p-2 font-semibold">Resumen diario · {e.filas} entrega(s) por completar</td> : <>
              <td className="whitespace-nowrap p-2 font-semibold">{e.ot || '—'}</td>
              <td className="max-w-56 p-2">{e.cliente || '—'}</td>
              <td className="whitespace-nowrap p-2">{e.dispatch_id ? <Link href={`/torre-control?despacho=${e.dispatch_id}`} className="font-semibold text-[#1F5C99] hover:underline">{e.servicio}</Link> : e.servicio}</td>
              <td className="p-2">{(e.guias ?? []).join(', ') || '—'}</td></>}
            <td className="max-w-72 break-words p-2">{[...e.para, ...e.copia].join(', ') || '—'}
              {e.modo !== 'ACTIVO' && <span className="block pt-0.5 text-[#6B655F]">{e.reales.length ? `Iría a: ${e.reales.join(', ')}` : e.tipo === 'RESUMEN' ? 'Sin destinatarios del resumen configurados' : 'OT sin responsable asignado'}</span>}</td>
            <td className="max-w-64 p-2"><StatusBadge tone={ESTADO[e.estado].tone}>{ESTADO[e.estado].label}</StatusBadge>
              {(e.actualizado || e.manual) && <span className="ml-1 text-[#6B655F]">{[e.actualizado && 'Actualizado', e.manual && 'A pedido'].filter(Boolean).join(' · ')}</span>}
              {e.error && <span className="block pt-0.5 text-[#8C1D18]">{e.error}{e.estado === 'PENDIENTE' && ' · se reintentará'}</span>}</td>
          </tr>)}</tbody>
        </DataTable></div>
        <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="correos" compact />
      </>}
    </section>

    {panel.ots && <section aria-label="Responsables por OT" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      <div className="p-3"><h2 className="text-sm font-bold text-[#1F1D1B]">Responsables por OT</h2>
        <p className="text-sm text-[#5E5954]">OT con despachos en los últimos 60 días. {sinResponsable ? `${sinResponsable} de ${panel.ots.length} sin responsable: usan los correos por defecto o no se envían.` : 'Todas tienen responsable.'}</p></div>
      <div className="max-h-96 overflow-auto"><table className="w-full min-w-[640px] text-xs">
        <thead className="sticky top-0 bg-[#F5F4F2] text-left text-[#45413D]"><tr><th scope="col" className="p-2">OT</th><th scope="col" className="p-2">Cliente</th><th scope="col" className="p-2">Recibe</th><th scope="col" className="p-2 text-right">Acciones</th></tr></thead>
        <tbody>{panel.ots.map(o => <tr key={o.ot} className="border-t border-[#EFECE8]">
          <td className="whitespace-nowrap p-2 font-semibold">{o.ot}</td><td className="p-2">{o.cliente || '—'}</td>
          <td className="p-2">{o.correos.join(', ') || <span className="font-semibold text-[#A85A1E]">Sin responsable</span>}</td>
          <td className="p-2 text-right"><button type="button" onClick={() => setAsignar(o)} aria-label={`Asignar responsables de la OT ${o.ot}`} className="h-8 rounded-md border border-[#C9C4BE] bg-white px-2.5 font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">Asignar</button></td>
        </tr>)}</tbody></table></div>
    </section>}

    {configurar && panel.config && <ConfigModal modo={panel.modo} config={panel.config} onClose={() => setConfigurar(false)} onDone={() => { setConfigurar(false); void cargar() }} />}
    {asignar && <AsignarModal ot={asignar} usuarios={panel.usuarios ?? []} onClose={() => setAsignar(null)} onDone={() => { setAsignar(null); void cargar() }} />}
  </div>
}

function Pie({ guardando, onClose, onGuardar, disabled }: { guardando: boolean; onClose: () => void; onGuardar: () => void; disabled?: boolean }) {
  return <div className="flex justify-end gap-2"><button type="button" onClick={onClose} disabled={guardando} className={btn}>Cancelar</button>
    <button type="button" onClick={onGuardar} disabled={guardando || disabled} className={primario}>{guardando && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}Guardar</button></div>
}

function ConfigModal({ modo: inicial, config: c, onClose, onDone }: { modo: Modo; config: Config; onClose: () => void; onDone: () => void }) {
  const [modo, setModo] = useState(inicial)
  const [v, setV] = useState({ piloto_correo: c.piloto_correo ?? '', responder_a: c.responder_a ?? '', defecto_correos: c.defecto_correos.join(', '), copia_correos: c.copia_correos.join(', '), resumen_correos: c.resumen_correos.join(', '), resumen_hora: c.resumen_hora })
  const [confirmo, setConfirmo] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const activar = modo === 'ACTIVO' && inicial !== 'ACTIVO'
  const guardar = async () => {
    setGuardando(true); setError('')
    try {
      await rpcEscritura(createClient(), 'correo_doc_configurar', { p: { modo, piloto_correo: v.piloto_correo.trim(), responder_a: v.responder_a.trim(), defecto_correos: lista(v.defecto_correos), copia_correos: lista(v.copia_correos),
        resumen_correos: lista(v.resumen_correos), resumen_hora: v.resumen_hora, ...(activar && confirmo ? { confirmar: 'ACTIVAR' } : {}) } })
      toast.success('Configuración guardada'); onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar') } finally { setGuardando(false) }
  }
  const texto = (k: 'piloto_correo' | 'responder_a' | 'defecto_correos' | 'copia_correos' | 'resumen_correos', label: string, ayuda: string) =>
    <label className="block text-[13px] text-[#5E5954]">{label}<input value={v[k]} onChange={e => setV({ ...v, [k]: e.target.value })} placeholder="nombre@jrmsac.com.pe" className={campo} /><span className="mt-0.5 block text-xs text-[#6B655F]">{ayuda}</span></label>
  return <Modal isOpen onClose={guardando ? () => {} : onClose} title="Configurar el envío automático" maxWidth="max-w-xl" footer={<Pie guardando={guardando} onClose={onClose} onGuardar={() => void guardar()} disabled={activar && !confirmo} />}>
    <div className="space-y-4 text-sm">
      <label className="block text-[13px] text-[#5E5954]">Modo<select value={modo} onChange={e => { setModo(e.target.value as Modo); setConfirmo(false) }} className={campo}>
        {(Object.keys(MODO) as Modo[]).map(k => <option key={k} value={k}>{MODO[k].label}</option>)}</select><span className="mt-0.5 block text-xs text-[#6B655F]">{MODO[modo].texto}</span></label>
      {modo !== inicial && <p className="rounded-md bg-[#E3ECF5] px-3 py-2 text-xs text-[#1F4A73]">Al cambiar de modo se empieza con los despachos que se completen desde ahora; los anteriores no se reenvían.</p>}
      {activar && <label className="flex items-start gap-2 rounded-md border border-[#D08A2E] bg-[#FBEBD9] px-3 py-2 text-[#7A3F0D]"><input type="checkbox" checked={confirmo} onChange={e => setConfirmo(e.target.checked)} className="mt-0.5 h-4 w-4" />Confirmo que los correos saldrán a los responsables de cada OT.</label>}
      {texto('piloto_correo', 'Correo del piloto', 'En modo piloto recibe todos los correos.')}
      {texto('defecto_correos', 'Correos por defecto', 'Reciben los documentos de las OT sin responsable. Separe varios con coma.')}
      {texto('copia_correos', 'En copia siempre', 'Reciben copia de todos los despachos.')}
      {texto('resumen_correos', 'Resumen diario de faltantes', 'Quienes cargan los documentos: reciben la lista de entregas incompletas, de lunes a sábado.')}
      <label className="block w-40 text-[13px] text-[#5E5954]">Hora del resumen<select value={v.resumen_hora} onChange={e => setV({ ...v, resumen_hora: Number(e.target.value) })} className={campo}>
        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select></label>
      {texto('responder_a', 'Respuestas a', 'Si alguien responde, el mensaje llega a este correo. Vacío: al remitente.')}
      <p className="text-xs text-[#6B655F]">Remitente: {c.remitente}. Por seguridad solo se envía a correos de la empresa.</p>
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}

function AsignarModal({ ot, usuarios, onClose, onDone }: { ot: OtFila; usuarios: Usuario[]; onClose: () => void; onDone: () => void }) {
  const [sel, setSel] = useState<string[]>(ot.asignados)
  const [q, setQ] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const guardar = async () => {
    setGuardando(true); setError('')
    try { await rpcEscritura(createClient(), 'correo_doc_asignar', { p_ot: ot.ot, p_usuarios: sel }); toast.success(`Responsables de la OT ${ot.ot} guardados`); onDone() }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar') } finally { setGuardando(false) }
  }
  const ver = usuarios.filter(u => !q.trim() || norm(`${u.nombre} ${u.correo} ${u.rol ?? ''}`).includes(norm(q.trim())))
  return <Modal isOpen onClose={guardando ? () => {} : onClose} title={`Responsables · OT ${ot.ot}`} maxWidth="max-w-lg" footer={<Pie guardando={guardando} onClose={onClose} onGuardar={() => void guardar()} />}>
    <div className="space-y-3 text-sm">
      <p className="text-[#5E5954]">{ot.cliente || 'Sin cliente'}. Reciben la guía y el Packing List de esta OT, además de los asignados en Contratos.</p>
      <label className="block text-[13px] text-[#5E5954]">Buscar usuario<input value={q} onChange={e => setQ(e.target.value)} className={campo} /></label>
      <ul className="max-h-72 divide-y divide-[#EFECE8] overflow-auto rounded-md border border-jrm-line">{ver.map(u => <li key={u.id}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-[#F5F4F2]">
        <input type="checkbox" checked={sel.includes(u.id)} onChange={e => setSel(e.target.checked ? [...sel, u.id] : sel.filter(x => x !== u.id))} className="h-4 w-4" />
        <span className="min-w-0"><span className="block font-semibold text-[#1F1D1B]">{u.nombre || u.correo}</span><span className="block text-xs text-[#6B655F]">{u.correo}{u.rol && ` · ${u.rol}`}</span></span></label></li>)}</ul>
      {!ver.length && <p className="text-[#6B655F]">Ningún usuario coincide.</p>}
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
    </div>
  </Modal>
}
