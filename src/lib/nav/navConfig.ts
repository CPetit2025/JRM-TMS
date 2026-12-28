import {
  Boxes,
  ArchiveRestore, BadgeCheck, BadgeDollarSign, Banknote, BarChart3, Briefcase, Building2, Calculator, CalendarClock, CalendarRange,
  ChartColumn, CircleCheckBig, CircleDot, ClipboardCheck, ClipboardList, Database, Factory, FileSignature,
  FileText, FileUp, Fuel, Gauge, HardHat, Home, KeyRound, Map as MapIcon, MapPin, PackageCheck, PackageSearch,
  Radar, ReceiptText, Route, Scale, Settings, Settings2, ShieldAlert, ShieldCheck, TriangleAlert,
  Timer, Truck, UserRound, Users, Wallet, Warehouse, Wrench, Forklift, History, LayoutDashboard, Hammer, CalendarCog, type LucideIcon,
} from 'lucide-react'

// Menú lateral: una sola lista para el sidebar, el buscador y el título de cada página.
// `show` replica exactamente las condiciones de permiso del menú anterior: el menú solo decide qué se muestra;
// el acceso real lo controlan proxy.ts y las políticas de la base de datos.

export type Has = (permission: string) => boolean
// Clase de activo de la pantalla (Flota y Mantenimiento): «filtro» muestra el selector Transporte / Equipos de almacén;
// «transporte» la pantalla solo trata unidades de transporte (rutas, jornadas).
export type NavClase = 'filtro' | 'transporte'
// Pantalla unida a otra: no aparece en el menú lateral; se llega por las pestañas de la pantalla principal y conserva
// su dirección, su permiso (canOpenPath) y su lugar en el buscador, favoritos y recientes.
export interface NavSubpage { href: string; label: string; show: (has: Has) => boolean; keywords?: string; clase?: NavClase }
export interface NavItem {
  href: string
  label: string
  icon: LucideIcon
  show: (has: Has) => boolean
  keywords?: string
  /** Pestaña de la propia pantalla principal (si tiene subpáginas). */
  tab?: string
  subpages?: NavSubpage[]
  clase?: NavClase
  /** Retirada del menú y del buscador; la dirección conserva su permiso (canOpenPath) por si hay que volver atrás. */
  hidden?: boolean
}
export interface NavGroup { title?: string; items: NavItem[] }
export interface NavSection { id: string; title: string; icon: LucideIcon; groups: NavGroup[] }

const any = (...p: string[]) => (has: Has) => p.some(x => has(x))

export const HOME_ITEM = (isAdmin: boolean): NavItem => ({
  href: '/', label: isAdmin ? 'Resumen ejecutivo' : 'Inicio', icon: isAdmin ? BarChart3 : Home, show: () => true, keywords: 'inicio panel resumen',
})

// Acceso fijo debajo de Inicio para todos los usuarios: el portal de seguimiento de su sede, sin código
export const SEGUIMIENTO_ITEM: NavItem = {
  href: '/seguimiento', label: 'Planificación y Seguimiento', icon: CalendarRange, show: () => true,
  keywords: 'seguimiento transporte portal publico link enlace cliente calendario ruta del dia planificacion',
}

export const NAV_SECTIONS: NavSection[] = [
  { id: 'hhee', title: 'Gestión de Personal', icon: Timer, groups: [{ items: [
    { href: '/hhee/solicitudes', label: 'Solicitud de HHEE', icon: ClipboardList, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'hhee horas extras solicitar aprobar pdf correo informe' },
    { href: '/hhee/asistencia', label: 'Control de Asistencia', icon: ClipboardCheck, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'personal control de asistencia' },
    { href: '/hhee/permisos', label: 'Permisos y compensaciones', icon: CalendarRange, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'personal permisos y compensaciones' },
    { href: '/hhee', label: 'Gestión diaria', icon: BarChart3, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'hhee panel gerencial causas recurrencia graficos' },
    { href: '/hhee/reportes', label: 'Reportes de Personal', icon: BarChart3, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'personal reportes de personal' },
    { href: '/hhee/personal', label: 'Lista de Personal', icon: Users, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'hhee alta personal trabajador remuneracion tarifa hora excel' },
    { href: '/hhee/horarios', label: 'Horarios', icon: CalendarClock, show: any('hhee','hhee-gerencia','hhee-solicitar','hhee-aprobar','hhee-validar','hhee-excepciones','hhee-costos','hhee-config'), keywords: 'personal horarios' },
    { href: '/hhee/configuracion', label: 'Áreas, accesos y causas', icon: Settings2, show: any('hhee-config') },
  ] }] },
  { id: 'analitica', title: 'Reportes y Analítica', icon: BarChart3, groups: [{ items: [
    { href: '/reportes', label: 'Centro de Analítica SCM', icon: BarChart3, show: any('dashboard', 'desempeno', 'reportes', 'despacho', 'monitoreo', 'caja', 'apt', 'mantenimiento-dashboard', 'flota-eficiencia', 'mantenimiento-soporte'), keywords: 'reportes analitica scm kpi indicador desempeno informes costos transporte flota apt avance' },
  ] }, { title: 'Reportes especializados', items: [
    { href: '/caja/reportes', label: 'Contabilidad y presupuestos', icon: ReceiptText, show: any('caja'), keywords: 'contabilidad presupuesto real rentabilidad reportes' },
    { href: '/mantenimiento/finanzas', label: 'Finanzas y TCO', icon: ChartColumn, show: any('mantenimiento-dashboard'), keywords: 'analitica costos tco' },

    { href: '/eficiencia-flota/transporte', label: 'Unidades de transporte', icon: Truck, show: any('flota-eficiencia', 'flota-eficiencia-carga'), keywords: 'costo por km tonelada km por galon' },
    { href: '/eficiencia-flota/equipos', label: 'Montacargas y elevación', icon: Forklift, show: any('flota-eficiencia', 'flota-eficiencia-carga'), keywords: 'montacargas horometro costo por hora plataforma' },
    { href: '/eficiencia-flota/rutas', label: 'Rutas y carga', icon: Route, show: any('flota-eficiencia', 'flota-eficiencia-carga'), keywords: 'toneladas viajes peso' },
    { href: '/eficiencia-flota/recambios', label: 'Recambios', icon: History, show: any('flota-eficiencia', 'flota-eficiencia-carga'), keywords: 'altas bajas renovacion' },
    { href: '/eficiencia-flota', label: 'Resumen y decisiones', icon: LayoutDashboard, show: any('flota-eficiencia', 'flota-eficiencia-carga'), keywords: 'eficiencia flota reemplazo tco costo por km' },
    { href: '/eficiencia-flota/datos', label: 'Datos y parámetros', icon: Database, show: any('flota-eficiencia', 'flota-eficiencia-carga'), keywords: 'carga excel horometro vida util' },
  ] }] },
  { id: 'comercial', title: 'Comercial', icon: Briefcase, groups: [{ items: [
    { href: '/clientes', label: 'Directorio Clientes', icon: Building2, show: any('clientes'), keywords: 'cliente ruc cartera' },
    { href: '/contratos', label: 'Contratos y OTs', icon: FileSignature, show: any('ot'), keywords: 'ot contrato subcontrato' },
    { href: '/solicitudes', label: 'Solicitud de Transporte', icon: ClipboardList, show: any('solicitudes'), keywords: 'solicitud transporte pedido carga requerimiento' },
    { href: '/proveedores', label: 'Proveedores', icon: Factory, show: any('proveedores', 'clientes', 'solicitudes', 'despacho'), keywords: 'proveedor materia prima mp insumos produccion proyectos ruc recojo' },
  ] }] },
  { id: 'operacion', title: 'Operación', icon: Truck, groups: [{ items: [
    // 6 entradas (informe del 22-dic-2026): cada etapa del viaje en una sola opción, con sus pantallas como pestañas.
    // Las pantallas unidas conservan su dirección y su permiso.
    { href: '/despacho', label: 'Programación y Ruteo', icon: PackageCheck, show: any('despacho'), keywords: 'despacho programacion ruta viaje unidad' },
    { href: '/despacho/contenido', label: 'Contenido por confirmar', icon: PackageSearch, show: any('despacho', 'contenido-confirmar'), keywords: 'contenido confirmar ot madre subcontrato error garantia que se despacha' },
    { href: '/despacho/tercerizaciones', label: 'Tercerizaciones · Compras', icon: FileText, show: any('despacho', 'compras-tercerizaciones', 'compras-aprobar', 'control-presupuestal', 'cierre-economico'), keywords: 'compras tercerizacion transporte cotizacion proveedor servicios' },
    { href: '/torre-control', label: 'Torre de Control', tab: 'Viajes', icon: Radar, show: any('monitoreo', 'despacho', 'torre-control'), keywords: 'torre control vista',
      subpages: [{ href: '/monitoreo', label: 'Mapa GPS', show: any('monitoreo'), keywords: 'monitoreo gps mapa seguimiento' },
        { href: '/despacho/incidencias', label: 'Incidencias en ruta', show: any('despacho', 'entregas-validacion'), keywords: 'incidencia ruta retraso espera averia accidente dano rechazo causa confirmada accion responsable conductor' }] },
    // Pendientes: lista única de documentos por completar (documentos_pendientes); es la pantalla de entrada
    { href: '/despacho/revision-cierres', label: 'Documentos y guías', tab: 'Pendientes', icon: FileText, show: any('documentario', 'despacho', 'entregas-validacion'), keywords: 'revision cierre viaje solicitud pendiente entregada reprogramada anulada sin entrega documentos pendientes documentacion guia firmada packing cargo validar',
      subpages: [{ href: '/despacho/documentos', label: 'Documentos de salida', show: any('documentario', 'packing-list', 'planificacion'), keywords: 'documentos de despacho planificacion auditor guia packing nota documentario conformidad' },
        { href: '/despacho/guias', label: 'Guías y retorno', show: any('documentario'), keywords: 'guia retorno cargo documentario despachos excel gr nota despacho vendedor transportista parihuelas tacos incidencia' }] },
    { href: '/despacho/control-presupuestal', label: 'Control presupuestal', tab: 'Cartera por OT', icon: Gauge, show: any('control-presupuestal', 'control-presupuestal-recomendar', 'control-presupuestal-autorizar', 'cierre-economico', 'despacho', 'contratos-servicios', 'caja', 'ot'), keywords: 'control presupuestal partida ot presupuesto tope 80 alerta 70 comprometido ejecutado margen desvio autorizacion cierre economico costo final flete grua montacarga estiba',
      subpages: [{ href: '/despacho/documentos/economico', label: 'Costos por ruta', show: any('cierre-economico', 'despacho', 'documentario'), keywords: 'costos por ruta cierre economico costo final flete' },
        { href: '/contratos/servicios', label: 'Registro de Servicios', show: any('contratos-servicios', 'clientes'), keywords: 'servicio realizado comprometido gasto montacarga grua estiba' }] },
    { href: '/despacho/servicios-ejecutados', label: 'Reportes de despacho', tab: 'Servicios ejecutados', icon: BarChart3, show: any('despacho', 'cierre-economico', 'contratos-servicios', 'control-presupuestal'), keywords: 'servicios ejecutados reporte flota propia tercero transportista proveedor empresa placa conductor cliente ot oc os rq costo flete excel',
      subpages: [{ href: '/despacho/programa-despacho', label: 'Programa de despacho (FR-DT.004)', show: any('despacho', 'flota', 'monitoreo', 'torre-control'), keywords: 'fr-dt.004 programa despacho control unidades km odometro vuelta espera descarga excel reporte' }] },
    // Los hallazgos de auditoría se registran solo en el WMS (Almacén → Hallazgos), decisión del 22-dic-2026
    { hidden: true, href: '/despacho/hallazgos', label: 'Hallazgos de auditoría', icon: ShieldAlert, show: any('hallazgos'), keywords: 'hallazgo auditoria despacho observacion no conformidad foto antes despues correccion validacion' },
  ] }] },
  { id: 'apt', title: 'Almacén APT', icon: Warehouse, groups: [{ items: [
    { href: '/apt/datos', label: 'Cargar datos del ERP', icon: FileUp, show: any('apt-carga'), keywords: 'carga erp excel actualizable despacho stock bodega despacho subir archivos movimientos verificacion cuadre catalogo' },
    { href: '/apt/erp', label: 'ERP: OT, guías y stock', icon: Database, show: any('apt', 'apt-carga'), keywords: 'erp actualizable despacho stock bodega ot pendiente contrato despachado guia fecha erp fecha tms listo para despachar sobrante flexline cientos' },
    { href: '/apt', label: 'Inventario multi‑almacén', icon: Boxes, show: any('apt', 'apt-carga'), keywords: 'apt inventario stock disponible estadia trazabilidad flujo bodegas almacenes 647 540 st contrato glosa lote ot guia traspaso materia prima perneria mro kardex' },
    { href: '/apt/pesos', label: 'Pesos de productos', icon: Scale, show: any('apt', 'apt-carga'), keywords: 'peso sin peso kg toneladas tn producto perneria perno estimado historial maestro unitario' },
    { href: '/apt/analitica', label: 'Analítica APT y Distribución', icon: BarChart3, show: any('apt', 'apt-carga'), keywords: 'analitica kpi permanencia fifo despachos distribucion trazabilidad calidad flujos variacion pareto pedidos avance cumplimiento' },
  ] }] },
  // Ordenado por el ciclo del taller: ver → detectar → planificar → ejecutar; luego activos y alquiler.
  // 8 entradas de mantenimiento (informe del 11-dic-2026): las pantallas afines van como pestañas de una principal que
  // los mismos roles ya pueden abrir (Soporte bajo el Centro, que ve quien tiene dashboard; Repuestos y Talleres bajo OT).
  // Las pantallas unidas (subpages) conservan su dirección y su permiso; los permisos son los mismos de antes.
  { id: 'flota', title: 'Flota y Mantenimiento', icon: Wrench, groups: [
    { title: 'Inicio', items: [
      { href: '/mantenimiento', label: 'Centro de Control', tab: 'Indicadores', icon: LayoutDashboard, clase: 'filtro', show: any('mantenimiento-dashboard'), keywords: 'mantenimiento cmms indicadores kpi disponibilidad mtbf mttr',
        subpages: [{ href: '/mantenimiento/copiloto', label: 'Resumen y alertas', clase: 'filtro', show: any('mantenimiento-dashboard'), keywords: 'resumen copiloto alertas bloqueadas recurrentes' },
          { href: '/mantenimiento/soporte', label: 'Soporte mecánico', clase: 'filtro', show: any('mantenimiento-soporte', 'mantenimiento-dashboard'), keywords: 'soporte mecanico tecnico respuesta productividad informe mensual kpi' }] },
    ] },
    { title: 'Detectar', items: [
      { href: '/mantenimiento/checklists', label: 'Inspecciones', icon: ClipboardCheck, clase: 'filtro', show: any('mantenimiento-flota'), keywords: 'checklist inspeccion pre uso fr-dt 007' },
      { href: '/mantenimiento/fallas', label: 'Fallas y averías', icon: TriangleAlert, clase: 'filtro', show: any('mantenimiento-fallas'), keywords: 'falla averia backlog' },
    ] },
    { title: 'Planificar', items: [
      { href: '/mantenimiento/plan-anual', label: 'Plan de mantenimiento', tab: 'Plan anual', icon: CalendarCog, show: any('mantenimiento-planes', 'mantenimiento-dashboard', 'mantenimiento-finanzas'), keywords: 'planificacion plan anual presupuesto calendario preventivo correctivo riesgo',
        subpages: [{ href: '/mantenimiento/preventivos', label: 'Planes preventivos', clase: 'filtro', show: any('mantenimiento-planes'), keywords: 'preventivo plan proyeccion calendario lecturas programador' }] },
    ] },
    { title: 'Ejecutar', items: [
      { href: '/mantenimiento/gestor-ot', label: 'Órdenes de trabajo', tab: 'Órdenes', icon: Hammer, clase: 'filtro', show: any('mantenimiento-ot'), keywords: 'ot taller orden trabajo',
        subpages: [{ href: '/mantenimiento/inventario', label: 'Repuestos', show: any('mantenimiento-ot'), keywords: 'repuesto inventario almacen kardex' },
          { href: '/mantenimiento/proveedores', label: 'Talleres y proveedores', show: any('mantenimiento-flota', 'mantenimiento-ot'), keywords: 'proveedor taller tarifario cotizacion garantia' }] },
    ] },
    { title: 'Activos', items: [
      { href: '/mantenimiento/flota', label: 'Flota 360°', icon: Truck, clase: 'filtro', show: any('mantenimiento-flota'), keywords: 'flota unidad placa vehiculo maestro conductores montacargas equipos' },
      { href: '/mantenimiento/documentos', label: 'Documentos y cumplimiento', icon: ShieldAlert, show: any('mantenimiento-vencimientos'), keywords: 'soat revision vencimiento documento multa siniestro' },
      { href: '/mantenimiento/neumaticos', label: 'Neumáticos', icon: CircleDot, clase: 'filtro', show: any('mantenimiento-flota'), keywords: 'neumatico llanta' },
      { href: '/flota/reporte-unidad', label: 'Operación de flota', tab: 'Jornadas', icon: Route, clase: 'transporte', show: any('mantenimiento-flota', 'despacho', 'flota-eficiencia'), keywords: 'control jornada reporte unidad placa km kilometraje odometro diario ot peso rutas ahorro',
        subpages: [{ href: '/flota/reporte-mensual', label: 'Reporte mensual', clase: 'transporte', show: any('mantenimiento-flota', 'despacho', 'flota-eficiencia'), keywords: 'reporte mensual flota unidades rutas km toneladas ahorro incidencias pdf excel' }] },
    ] },
    { title: 'Alquiler', items: [
      { href: '/flota/contratos-alquiler', label: 'Contratos de alquiler', icon: KeyRound, show: any('mantenimiento-flota'), keywords: 'alquiler contrato' },
      { href: '/flota/liquidaciones-alquiler', label: 'Liquidaciones de alquiler', icon: Calculator, show: any('mantenimiento-flota'), keywords: 'alquiler liquidacion seco' },
    ] },
  ] },
  { id: 'caja', title: 'Caja de Transporte', icon: Wallet, groups: [{ items: [
    { href: '/caja/anticipos', label: 'Anticipos', icon: Banknote, show: any('caja-anticipos'), keywords: 'anticipo adelanto' },
    { href: '/caja/gastos', label: 'Registro de Gastos', icon: ReceiptText, show: any('caja-gastos'), keywords: 'gasto comprobante' },
    { href: '/caja/combustible', label: 'Control de Combustible', icon: Fuel, show: any('caja-combustible'), keywords: 'combustible petroleo galones' },
    { href: '/caja/aprobaciones', label: 'Aprobación de Gastos', icon: BadgeCheck, show: any('caja-aprobacion'), keywords: 'aprobar gasto' },
    { href: '/caja/liquidaciones', label: 'Liquidación de Viajes', icon: CircleCheckBig, show: any('caja-liquidaciones'), keywords: 'liquidacion viaje rendicion' },
    { href: '/caja/conductores', label: 'Cuenta de Conductores', icon: UserRound, show: any('caja-anticipos', 'caja-liquidaciones'), keywords: 'conductor cuenta saldo' },
    { href: '/caja/cajas', label: 'Cajas y Fondos', icon: ArchiveRestore, show: any('caja-fondos'), keywords: 'caja fondo reposicion' },
    { href: '/caja', label: 'Panel de Caja', icon: Wallet, show: any('caja'), keywords: 'caja' },
    { href: '/caja/tarifario', label: 'Reglas de Caja', icon: Scale, show: any('caja-tarifario'), keywords: 'tarifario reglas viaticos topes' },
  ] }] },
  { id: 'maestros', title: 'Proveedores logísticos', icon: Database, groups: [{ items: [
    { href: '/maestros/proveedores', label: 'Proveedores logísticos', icon: Factory, show: any('proveedores-logisticos', 'despacho', 'torre-control', 'tarifas'), keywords: 'proveedor transportista montacarga conductor placa licencia empresa' },
    { href: '/maestros/tarifas', label: 'Tarifario de Transporte', icon: BadgeDollarSign, show: any('tarifas'), keywords: 'tarifa flete precio' },
    { href: '/maestros/trabajadores', label: 'Personal interno', icon: HardHat, show: any('maestros-trabajadores'), keywords: 'trabajador interno conductor ayudante' },
    { href: '/despacho/puntos-entrega', label: 'Puntos de entrega (geocercas)', icon: MapIcon, show: any('despacho', 'monitoreo', 'torre-control'), keywords: 'geocerca punto entrega destino planta radio gps ubicacion llegada salida mapa' },
  ] }] },
  { id: 'admin', title: 'Administración', icon: Settings, groups: [{ items: [
    { href: '/configuracion', label: 'Configuración General', icon: Settings2, show: any('configuracion'), keywords: 'configuracion ajustes' },
    { href: '/configuracion/ubicaciones', label: 'Geocercas (Bases)', icon: MapPin, show: any('configuracion'), keywords: 'geocerca base ubicacion' },
    { href: '/permisos', label: 'Roles y Permisos', icon: ShieldCheck, show: any('permisos'), keywords: 'rol permiso' },
    { href: '/usuarios', label: 'Usuarios del Sistema', icon: Users, show: any('usuarios'), keywords: 'usuario' },
  ] }] },
]

// Sección e ítem visibles para el usuario (sin grupos ni secciones vacías)
export function visibleSections(has: Has, denied: (href: string) => boolean = () => false): NavSection[] {
  const ok = (x: { show: (has: Has) => boolean; href: string; hidden?: boolean }) => !x.hidden && x.show(has) && !denied(x.href)
  // Quien no ve la pantalla principal pero sí alguna unida a ella conserva su acceso: la primera ocupa el lugar en el menú
  const visible = (i: NavItem): NavItem[] => {
    const subs = (i.subpages || []).filter(ok)
    if (ok(i)) return [i.subpages ? { ...i, subpages: subs } : i]
    if (i.hidden || !subs.length) return []
    return [{ ...subs[0], icon: i.icon, subpages: subs.slice(1) }]
  }
  return NAV_SECTIONS.map(s => ({ ...s, groups: s.groups.map(g => ({ ...g, items: g.items.flatMap(visible) }))
    .filter(g => g.items.length) }))
    .filter(s => s.groups.length)
}

// `parent`: la pantalla principal de una subpágina (la que se marca en el menú lateral y lleva las pestañas).
export interface NavEntry { item: NavItem; section: NavSection | null; group?: string; parent?: NavItem }
export function flatEntries(sections: NavSection[], home?: NavItem, fixed: NavItem[] = []): NavEntry[] {
  const out: NavEntry[] = [...(home ? [home] : []), ...fixed].map(item => ({ item, section: null }))
  sections.forEach(s => s.groups.forEach(g => g.items.forEach(item => {
    out.push({ item, section: s, group: g.title })
    for (const sp of item.subpages || []) out.push({ item: { ...sp, icon: item.icon }, section: s, group: g.title, parent: item })
  })))
  return out
}

/** Pestañas de una pantalla con subpáginas (la principal primero); vacío si la pantalla no las tiene. */
export function entryTabs(entry: NavEntry | null): Array<{ href: string; label: string; clase?: NavClase }> {
  const main = entry?.parent ?? entry?.item
  if (!main?.subpages?.length) return []
  return [{ href: main.href, label: main.tab || main.label, clase: main.clase }, ...main.subpages.map(s => ({ href: s.href, label: s.label, clase: s.clase }))]
}

// Ítem activo: el de dirección más larga que coincide (así /apt/flujo/kardex marca Kardex y /contratos/123 marca Contratos)
export function activeEntry(entries: NavEntry[], pathname: string): NavEntry | null {
  let best: NavEntry | null = null
  for (const e of entries) {
    const h = e.item.href
    const hit = h === '/' ? pathname === '/' : pathname === h || pathname.startsWith(h + '/')
    if (hit && (!best || h.length > best.item.href.length)) best = e
  }
  return best
}

export const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
