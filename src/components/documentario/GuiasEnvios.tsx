'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Mail, RefreshCw, Search, Settings, X } from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { Modal } from '@/components/ui/modal'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import { useNotifications } from '@/components/NotificationProvider'
import { fechaHoraPe, rpcEscritura } from '@/lib/documentario/guias-ui'

// Correos del TMS: documentos completos y Programa de despacho (docs/onprem/correo-documentos.md)
type Modo = 'APAGADO' | 'SIMULACION' | 'PILOTO' | 'ACTIVO'
type Estado = 'PENDIENTE' | 'ENVIANDO' | 'ENVIADO' | 'SIMULADO' | 'ERROR' | 'SIN_DESTINATARIO'
type Envio = {
  id: string; tipo: 'DOCUMENTOS' | 'RESUMEN' | 'PROGRAMA'; modo: Modo; estado: Estado; actualizado: boolean; manual: boolean; para: string[]; copia: string[]; reales: string[]; error: string | null
  intentos: number; created_at: string; enviado_at: string | null; dispatch_id: string | null; ot: string | null; cliente: string | null; servicio: string | null; guias: string[] | null; filas: number | null; desde: string | null; hasta: string | null
}
type Config = { piloto_correo: string | null; responder_a: string | null; docs_activo: boolean; programa_activo: boolean; remitente: string }
type OtFila = { ot: string; cliente: string | null; origen: 'OT' | 'CONTRATOS' | null; correos: string[]; esperando: number }
type Usuario = { id: string; nombre: string; correo: string; rol: string | null }
type Panel = { success: boolean; error?: string; gestor: boolean; modo: Modo; docs_activo: boolean; programa_activo: boolean; config: Config | null; usados_24h: number; tope: number; envios: Envio[]; usuarios: Usuario[] | null }

const MODO: Record<Modo, { label: string; tone: StatusTone; texto: string }> = {
  APAGADO: { label: 'Apagado', tone: 'neutral', texto: 'No se arma ni se envía ningún correo.' },
  SIMULACION: { label: 'Simulación', tone: 'info', texto: 'Se arman los correos y los PDF en el servidor, pero no sale ninguno.' },
  PILOTO: { label: 'Piloto', tone: 'warning', texto: 'Todos los correos llegan solo al correo del piloto, con el aviso de a quién irían.' },
  ACTIVO: { label: 'Activo', tone: 'success', texto: 'Los correos salen al administrador de contrato de cada OT.' },
}
const ESTADO: Record<Estado, { label: string; tone: StatusTone }> = {
  PENDIENTE: { label: 'En cola', tone: 'info' }, ENVIANDO: { label: 'Enviando', tone: 'info' }, ENVIADO: { label: 'Enviado', tone: 'success' },
  SIMULADO: { label: 'Simulado', tone: 'neutral' }, ERROR: { label: 'Error', tone: 'danger' }, SIN_DESTINATARIO: { label: 'Espera administrador', tone: 'warning' },
}
const COLS: { h: string; v: (e: Envio) => string | number | null }[] = [
  { h: 'Fecha', v: e => e.created_at }, { h: 'OT', v: e => e.ot }, { h: 'Cliente', v: e => e.cliente }, { h: 'Servicio', v: e => e.servicio }, { h: 'Guía', v: e => (e.guias ?? []).join(', ') },
  { h: 'Destinatarios', v: e => [...e.para, ...e.copia].join(', ') }, { h: 'Estado', v: e => ESTADO[e.estado].label },
]
const btn = 'inline-flex min-h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50'
const primario = 'inline-flex min-h-10 items-center gap-2 rounded-md bg-jrm-navy px-3 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50'
const campo = 'mt-1 block h-10 w-full rounded-md border border-[#C9C4BE] bg-white px-3 text-sm text-[#1F1D1B] focus:outline-none focus:ring-2 focus:ring-[#2F6FA8]'
const dia = (v: string | null) => v?.split('-').reverse().join('/') ?? '—'
const norm = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export function GuiasEnvios({ ot = null }: { ot?: string | null }) {
  const { reload: recargarCampana } = useNotifications()
  const supabase = useMemo(() => createClient(), [])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [error, setError] = useState('')
  const [cargando, setCargando] = useState(true)
  const [buscar, setBuscar] = useState('')
  const [estado, setEstado] = useState<Estado | ''>('')
  const [configurar, setConfigurar] = useState(false)
  const [asignar, setAsignar] = useState<OtFila[] | null>(null)
  const [version, setVersion] = useState(0)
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

  if (!panel) return error ? <p role="alert" className="rounded-jrm border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>
    : <p role="status" className="flex justify-center p-8"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando…</span></p>
  const m = MODO[panel.modo]

  return <div className="space-y-3">
    <section aria-label="Estado del envío automático" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-jrm border border-jrm-line bg-jrm-surface p-3 text-sm shadow-jrm-card">
      <span className="flex items-center gap-2 font-semibold text-[#1F1D1B]"><Mail aria-hidden className="h-4 w-4" />Correos <StatusBadge tone={m.tone}>{m.label}</StatusBadge></span>
      <span className="min-w-60 flex-1 text-[#5E5954]">{m.texto} Documentos completos: {panel.docs_activo ? 'automático' : 'apagado'}. Programa de despacho: {panel.programa_activo ? 'a confirmación del usuario' : 'apagado'}.</span>
      <span className="text-[#5E5954]">Últimas 24 h: <b className="text-[#1F1D1B]">{panel.usados_24h}</b> de {panel.tope}</span>
      {panel.gestor && <button type="button" onClick={() => setConfigurar(true)} className={btn}><Settings aria-hidden className="h-4 w-4" />Configurar</button>}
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
            {e.tipo === 'RESUMEN' ? <td colSpan={4} className="p-2 font-semibold">Resumen diario · {e.filas} entrega(s) por completar</td>
              : e.tipo === 'PROGRAMA' ? <td colSpan={4} className="p-2 font-semibold">Programa de despacho · {dia(e.desde)} al {dia(e.hasta)} · {e.filas} parada(s)</td> : <>
              <td className="whitespace-nowrap p-2 font-semibold">{e.ot || '—'}</td>
              <td className="max-w-56 p-2">{e.cliente || '—'}</td>
              <td className="whitespace-nowrap p-2">{e.dispatch_id ? <Link href={`/torre-control?despacho=${e.dispatch_id}`} className="font-semibold text-[#1F5C99] hover:underline">{e.servicio}</Link> : e.servicio}</td>
              <td className="p-2">{(e.guias ?? []).join(', ') || '—'}</td></>}
            <td className="max-w-72 break-words p-2">{[...e.para, ...e.copia].join(', ') || '—'}
              {e.modo !== 'ACTIVO' && <span className="block pt-0.5 text-[#6B655F]">{e.reales.length ? `Iría a: ${e.reales.join(', ')}` : e.tipo === 'RESUMEN' ? 'Sin destinatarios' : 'OT sin administrador registrado: no se envía'}</span>}</td>
            <td className="max-w-64 p-2"><StatusBadge tone={ESTADO[e.estado].tone}>{ESTADO[e.estado].label}</StatusBadge>
              {(e.actualizado || (e.manual && e.tipo === 'DOCUMENTOS')) && <span className="ml-1 text-[#6B655F]">{[e.actualizado && 'Actualizado', e.manual && 'A pedido'].filter(Boolean).join(' · ')}</span>}
              {e.error && <span className="block pt-0.5 text-[#8C1D18]">{e.error}{e.estado === 'PENDIENTE' && ' · se reintentará'}</span>}</td>
          </tr>)}</tbody>
        </DataTable></div>
        <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="correos" compact />
      </>}
    </section>

    {panel.gestor && <Administradores key={version} inicial={version ? '' : ot ?? ''} onEditar={setAsignar} />}

    {configurar && panel.config && <ConfigModal modo={panel.modo} config={panel.config} onClose={() => setConfigurar(false)} onDone={() => { setConfigurar(false); void cargar() }} />}
    {asignar && <AsignarModal ots={asignar} usuarios={panel.usuarios ?? []} onClose={() => setAsignar(null)} onDone={() => { setAsignar(null); setVersion(n => n + 1); void cargar(); recargarCampana() }} />}
  </div>
}

function Pie({ error, guardando, onClose, onGuardar, disabled }: { error: string; guardando: boolean; onClose: () => void; onGuardar: () => void; disabled?: boolean }) {
  return <div className="flex flex-wrap items-center justify-end gap-2">{error && <p role="alert" className="mr-auto min-w-0 flex-1 text-sm font-semibold text-rose-800">{error}</p>}<button type="button" onClick={onClose} disabled={guardando} className={btn}>Cancelar</button>
    <button type="button" onClick={onGuardar} disabled={guardando || disabled} className={primario}>{guardando && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}Guardar</button></div>
}

function ConfigModal({ modo: inicial, config: c, onClose, onDone }: { modo: Modo; config: Config; onClose: () => void; onDone: () => void }) {
  const [modo, setModo] = useState(inicial)
  const [v, setV] = useState({ piloto_correo: c.piloto_correo ?? '', responder_a: c.responder_a ?? '', docs_activo: c.docs_activo, programa_activo: c.programa_activo })
  const [confirmo, setConfirmo] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const activar = modo === 'ACTIVO' && inicial !== 'ACTIVO'
  const guardar = async () => {
    setGuardando(true); setError('')
    try {
      await rpcEscritura(createClient(), 'correo_doc_configurar', { p: { ...v, ...(modo !== inicial ? { modo } : {}), ...(activar && confirmo ? { confirmar: 'ACTIVAR' } : {}) } })
      toast.success('Configuración guardada'); onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar') } finally { setGuardando(false) }
  }
  const texto = (k: 'piloto_correo' | 'responder_a', label: string, ayuda: string) =>
    <label className="block text-[13px] text-[#5E5954]">{label}<input value={v[k]} onChange={e => setV({ ...v, [k]: e.target.value })} placeholder="nombre@jrmsac.com.pe" className={campo} /><span className="mt-0.5 block text-xs text-[#6B655F]">{ayuda}</span></label>
  const caso = (k: 'docs_activo' | 'programa_activo', label: string, ayuda: string) =>
    <label className="flex cursor-pointer items-start gap-3 p-3"><input type="checkbox" checked={v[k]} onChange={e => setV({ ...v, [k]: e.target.checked })} className="mt-0.5 h-4 w-4" />
      <span><span className="block font-semibold text-[#1F1D1B]">{label}</span><span className="block text-xs text-[#6B655F]">{ayuda}</span></span></label>
  return <Modal isOpen onClose={guardando ? () => {} : onClose} title="Configurar los correos" maxWidth="max-w-xl" footer={<Pie error={error} guardando={guardando} onClose={onClose} onGuardar={() => void guardar()} disabled={activar && !confirmo} />}>
    <div className="space-y-4 text-sm">
      <label className="block text-[13px] text-[#5E5954]">Modo<select value={modo} onChange={e => { setModo(e.target.value as Modo); setConfirmo(false) }} className={campo}>
        {(Object.keys(MODO) as Modo[]).map(k => <option key={k} value={k}>{MODO[k].label}</option>)}</select><span className="mt-0.5 block text-xs text-[#6B655F]">{MODO[modo].texto}</span></label>
      {modo !== inicial && <p className="rounded-md bg-[#E3ECF5] px-3 py-2 text-xs text-[#1F4A73]">Al cambiar de modo se empieza con los despachos que se completen desde ahora; los anteriores no se reenvían.</p>}
      {activar && <label className="flex items-start gap-2 rounded-md border border-[#D08A2E] bg-[#FBEBD9] px-3 py-2 text-[#7A3F0D]"><input type="checkbox" checked={confirmo} onChange={e => setConfirmo(e.target.checked)} className="mt-0.5 h-4 w-4" />Confirmo que los correos saldrán al administrador de contrato de cada OT.</label>}
      {texto('piloto_correo', 'Correo del piloto', 'En modo piloto recibe todos los correos.')}
      <fieldset className="divide-y divide-[#EFECE8] rounded-md border border-jrm-line"><legend className="ml-2 px-1 text-[13px] text-[#5E5954]">Casos de notificación</legend>
        {caso('docs_activo', 'Documentos completos', 'Automático: guía validada y Packing List cargado de un servicio.')}
        {caso('programa_activo', 'Programa de despacho', 'Solo cuando un usuario lo confirma en Programa de despacho.')}</fieldset>
      {texto('responder_a', 'Respuestas a', 'Si alguien responde, el mensaje llega a este correo. Vacío: al remitente.')}
      <p className="text-xs text-[#6B655F]">Remitente: {c.remitente}. Por seguridad solo se envía a correos de la empresa.</p>
    </div>
  </Modal>
}

function Administradores({ inicial, onEditar }: { inicial: string; onEditar: (ots: OtFila[]) => void }) {
  const [ots, setOts] = useState<OtFila[] | null>(null)
  const [error, setError] = useState('')
  const [q, setQ] = useState(inicial)
  const seccion = useRef<HTMLElement>(null)
  useEffect(() => { if (inicial) seccion.current?.scrollIntoView({ block: 'start' }) }, [inicial])
  const [soloSin, setSoloSin] = useState(false)
  const [marcadas, setMarcadas] = useState<string[]>([])
  useEffect(() => {
    let vigente = true
    const t = setTimeout(async () => {
      const { data, error: e } = await createClient().rpc('correo_doc_ots', { p_buscar: q.trim() || null })
      if (!vigente) return
      const r = data as { success: boolean; error?: string; ots: OtFila[] } | null
      if (e || !r?.success) setError(e?.message || r?.error || 'No se pudo consultar las OT'); else { setOts(r.ots); setError(''); setMarcadas([]) }
    }, q ? 300 : 0)
    return () => { vigente = false; clearTimeout(t) }
  }, [q])
  const sin = (ots ?? []).filter(o => !o.correos.length).length
  const filas = (ots ?? []).filter(o => !soloSin || !o.correos.length), sel = filas.filter(o => marcadas.includes(o.ot))
  return <section ref={seccion} aria-label="Administradores por OT" className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
    <div className="flex flex-wrap items-end gap-3 p-3">
      <div className="min-w-60 flex-1"><h2 className="text-sm font-bold text-[#1F1D1B]">Administrador de contrato por OT</h2>
        <p className="text-sm text-[#5E5954]">Solo él recibe los correos de la OT. Si no hay uno registrado, no se envía: el correo espera y sale al registrarlo. {ots && !q && (sin ? `Faltan ${sin} de ${ots.length} OT.` : 'Todas las OT recientes tienen administrador.')}</p></div>
      <label className="flex h-10 items-center gap-2 text-sm text-[#1F1D1B]"><input type="checkbox" checked={soloSin} onChange={e => setSoloSin(e.target.checked)} className="h-4 w-4" />Solo sin administrador</label>
      <input value={q} onChange={e => setQ(e.target.value)} aria-label="Buscar OT o cliente" placeholder="Cualquier OT o cliente" className={`${filterControl} w-56`} />
      <button type="button" disabled={!sel.length} onClick={() => onEditar(sel)} className={primario}>Registrar{sel.length ? ` en ${sel.length} OT` : ''}</button>
    </div>
    {error && <p role="alert" className="mx-3 mb-3 rounded-md bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {!ots ? !error && <p role="status" className="flex justify-center p-6"><Loader2 aria-hidden className="h-5 w-5 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando OT…</span></p>
      : <div className="max-h-96 overflow-auto"><table className="w-full min-w-[640px] text-xs">
        <thead className="sticky top-0 bg-[#F5F4F2] text-left text-[#45413D]"><tr>
          <th scope="col" className="w-10 p-2"><input type="checkbox" aria-label="Marcar todas" checked={!!filas.length && sel.length === filas.length} onChange={e => setMarcadas(e.target.checked ? filas.map(o => o.ot) : [])} className="h-4 w-4" /></th>
          {['OT', 'Cliente', 'Administrador', 'En espera'].map(h => <th key={h} scope="col" className="p-2">{h}</th>)}<th scope="col" className="p-2 text-right">Acciones</th></tr></thead>
        <tbody>{filas.map(o => <tr key={o.ot} className="border-t border-[#EFECE8]">
          <td className="p-2"><input type="checkbox" aria-label={`Marcar la OT ${o.ot}`} checked={marcadas.includes(o.ot)} onChange={e => setMarcadas(e.target.checked ? [...marcadas, o.ot] : marcadas.filter(x => x !== o.ot))} className="h-4 w-4" /></td>
          <td className="whitespace-nowrap p-2 font-semibold">{o.ot}</td><td className="p-2">{o.cliente || '—'}</td>
          <td className="p-2">{o.correos.length ? <>{o.correos.join(', ')}{o.origen === 'CONTRATOS' && <span className="text-[#6B655F]"> · desde Contratos</span>}</> : <span className="font-semibold text-[#A85A1E]">Sin registrar</span>}</td>
          <td className="p-2">{o.esperando ? <span className="font-semibold text-[#A85A1E]">{o.esperando} correo(s)</span> : '—'}</td>
          <td className="p-2 text-right"><button type="button" aria-label={`${o.correos.length ? 'Cambiar' : 'Registrar'} administrador de la OT ${o.ot}`} onClick={() => onEditar([o])}
            className="h-8 rounded-md border border-[#C9C4BE] bg-white px-2.5 font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]">{o.correos.length ? 'Cambiar' : 'Registrar'}</button></td></tr>)}</tbody></table>
        {!filas.length && <p className="p-4 text-center text-sm text-[#6B655F]">Ninguna OT con estos filtros.</p>}
        {ots.length === 300 && <p className="p-3 text-center text-xs text-[#6B655F]">Se muestran 300 OT. Use el buscador para llegar a otras.</p>}</div>}
  </section>
}

function AsignarModal({ ots, usuarios, onClose, onDone }: { ots: OtFila[]; usuarios: Usuario[]; onClose: () => void; onDone: () => void }) {
  const una = ots.length === 1 ? ots[0] : null
  const [sel, setSel] = useState<string[]>(una?.correos ?? [])
  const [q, setQ] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const escrito = q.trim().toLowerCase(), esCorreo = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(escrito)
  const agregar = () => { if (esCorreo && !sel.includes(escrito)) setSel([...sel, escrito]); setQ('') }
  const guardar = async () => {
    if (esCorreo && !sel.includes(escrito)) { setError(`Falta agregar ${escrito}, o borre lo escrito.`); return }
    setGuardando(true); setError('')
    try { await rpcEscritura(createClient(), 'correo_doc_asignar', { p_ots: ots.map(o => o.ot), p_correos: sel }); toast.success(sel.length ? `Administrador registrado en ${una ? `la OT ${una.ot}` : `${ots.length} OT`}` : 'Registro retirado'); onDone() }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar') } finally { setGuardando(false) }
  }
  const ver = usuarios.filter(u => !escrito || norm(`${u.nombre} ${u.correo} ${u.rol ?? ''}`).includes(norm(escrito)))
  return <Modal isOpen onClose={guardando ? () => {} : onClose} title={`Administrador · ${una ? `OT ${una.ot}` : `${ots.length} OT`}`} maxWidth="max-w-lg" footer={<Pie error={error} guardando={guardando} onClose={onClose} onGuardar={() => void guardar()} disabled={!sel.length && una?.origen !== 'OT'} />}>
    <div className="space-y-3 text-sm">
      <p className="text-[#5E5954]">{una ? `${una.cliente || 'Sin cliente'}. ${una.origen === 'CONTRATOS' ? 'Viene de Contratos: aquí puede reemplazarlo; para quitarlo, hágalo en Contratos.' : 'Vacío: se quita el registro; si Contratos tampoco tiene titular, sus correos quedan en espera.'}` : `Reemplaza al administrador de las OT ${ots.map(o => o.ot).join(', ')}.`}</p>
      <ul aria-label="Seleccionados" className="flex flex-wrap gap-1.5">{sel.map(c => <li key={c} className="flex items-center gap-1 rounded-md bg-[#E3ECF5] py-1 pl-2.5 pr-1 text-[13px] text-[#1F4A73]">{c}
        <button type="button" onClick={() => setSel(sel.filter(x => x !== c))} aria-label={`Quitar ${c}`} className="rounded p-1 hover:bg-white"><X aria-hidden className="h-3.5 w-3.5" /></button></li>)}
        {!sel.length && <li className="text-[#6B655F]">Nadie registrado.</li>}</ul>
      <div className="flex items-end gap-2"><label className="block flex-1 text-[13px] text-[#5E5954]">Buscar usuario o escribir un correo de la empresa<input type="email" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); agregar() } }} className={campo} /></label>
        <button type="button" onClick={agregar} disabled={!esCorreo} className={btn}>Agregar</button></div>
      <ul className="max-h-60 divide-y divide-[#EFECE8] overflow-auto rounded-md border border-jrm-line">{ver.map(u => <li key={u.id}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-[#F5F4F2]">
        <input type="checkbox" checked={sel.includes(u.correo)} onChange={e => setSel(e.target.checked ? [...sel, u.correo] : sel.filter(x => x !== u.correo))} className="h-4 w-4" />
        <span className="min-w-0"><span className="block font-semibold text-[#1F1D1B]">{u.nombre || u.correo}</span><span className="block text-xs text-[#6B655F]">{u.correo}{u.rol && ` · ${u.rol}`}</span></span></label></li>)}</ul>
      {!ver.length && <p className="text-[#6B655F]">Ningún usuario coincide. {esCorreo ? 'Pulse Agregar para usar ese correo.' : 'Puede escribir el correo completo.'}</p>}
    </div>
  </Modal>
}
