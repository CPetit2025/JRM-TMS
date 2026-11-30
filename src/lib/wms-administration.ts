export const WMS_PERMISSIONS = [
  ['almacen-lectura', 'Consulta de almacén'],
  ['almacen-etiquetado', 'Recepción y etiquetado'],
  ['almacen-picking', 'Picking'],
  ['almacen-packing', 'Packing y LPN'],
  ['almacen-carga', 'Carga y conciliación'],
  ['almacen-supervisor', 'Supervisión de almacén'],
  ['almacen-auditoria', 'Auditoría de despacho'],
  ['almacen-inventario', 'Gestión de inventarios'],
] as const

// Pantallas del menú WMS y los permisos que las abren (cualquiera de ellos). Solo informativo para Roles WMS.
// shortcut: copia de las reglas de src/app/almacen/layout.tsx (rama feature/warehouse-wms-portal); actualizar al agregar pantallas WMS.
export const WMS_SCREENS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Centro WMS', ['almacen-lectura', 'almacen-supervisor', 'almacen-etiquetado', 'almacen-picking', 'almacen-packing', 'almacen-carga']],
  ['01 · Recepción por IPT', ['almacen-etiquetado']],
  ['02 · Control de recepción', ['almacen-lectura', 'almacen-supervisor', 'almacen-etiquetado', 'almacen-picking', 'almacen-packing', 'almacen-carga']],
  ['Consolidar paquetes', ['almacen-picking', 'almacen-supervisor']],
  ['Etiquetar rótulo antiguo', ['almacen-picking', 'almacen-etiquetado', 'almacen-supervisor']],
  ['Picking', ['almacen-lectura', 'almacen-picking', 'almacen-packing', 'almacen-supervisor']],
  ['Auditoría', ['almacen-auditoria', 'almacen-supervisor']],
  ['Packing List', ['almacen-lectura', 'almacen-picking', 'almacen-packing', 'almacen-carga', 'almacen-auditoria', 'almacen-supervisor']],
  ['Carga', ['almacen-carga', 'almacen-supervisor']],
  ['Hallazgos', ['almacen-auditoria', 'almacen-supervisor', 'almacen-picking', 'almacen-packing', 'almacen-carga', 'almacen-lectura']],
  ['Indicadores de despacho', ['almacen-lectura', 'almacen-supervisor', 'almacen-auditoria']],
  ['Inventario APT', ['almacen-lectura', 'almacen-carga', 'almacen-supervisor', 'almacen-etiquetado', 'almacen-picking', 'almacen-packing', 'almacen-auditoria']],
  ['Inventario (campañas de conteo)', ['almacen-etiquetado', 'almacen-carga', 'almacen-supervisor', 'almacen-inventario']],
  ['Existencias', ['almacen-lectura', 'almacen-inventario', 'almacen-supervisor', 'almacen-etiquetado', 'almacen-carga', 'almacen-picking', 'almacen-packing']],
  ['Devoluciones', ['almacen-inventario', 'almacen-supervisor', 'almacen-etiquetado', 'almacen-lectura']],
  ['Diferencias y ajustes', ['almacen-inventario', 'almacen-supervisor']],
  ['Indicadores de inventario', ['almacen-lectura', 'almacen-supervisor', 'almacen-inventario']],
  ['Stock ERP', ['almacen-lectura', 'almacen-carga', 'almacen-supervisor']],
  ['Conciliación', ['almacen-carga', 'almacen-supervisor']],
  ['Actualizaciones (ERP e ingresos)', ['almacen-carga', 'almacen-supervisor']],
  ['Ubicaciones', ['almacen-inventario', 'almacen-supervisor']],
  ['Embalajes, tipos de unidad y etiquetas', ['almacen-supervisor']],
]

/** Pantallas que agrega un permiso además de las de Consulta de almacén (que todo rol WMS tiene). */
export const wmsScreensFor = (permission: string) => WMS_SCREENS
  .filter(([, perms]) => perms.includes(permission) && (permission === 'almacen-lectura' || !perms.includes('almacen-lectura')))
  .map(([name]) => name)

/** Todas las pantallas que ve un rol con estos permisos. */
export const wmsScreensOf = (permissions: readonly string[]) => WMS_SCREENS.filter(([, perms]) => perms.some(p => permissions.includes(p))).map(([name]) => name)

export function validateWmsAccount(body: Record<string, unknown>, creating: boolean) {
  for (const key of ['first_name', 'last_name', 'username', 'document_number', 'phone', 'role_id']) {
    if (typeof body[key] !== 'string' || (body[key] as string).length > 120) throw new Error('Datos de usuario inválidos')
  }
  const email = (body.username as string).trim().toLowerCase()
  if (!/^[^\s@]+@jrmsac\.com\.pe$/.test(email)) throw new Error('Se requiere correo corporativo @jrmsac.com.pe')
  if (!(body.first_name as string).trim() || !(body.last_name as string).trim() || !(body.document_number as string).trim() || (body.document_number as string).length > 20 || !body.role_id) throw new Error('Complete nombre, apellidos, documento y rol WMS')
  if (typeof body.is_active !== 'boolean') throw new Error('Seleccione el estado de acceso WMS')
  if (body.password !== undefined && typeof body.password !== 'string') throw new Error('Contraseña inválida')
  const password = body.password as string | undefined
  if ((creating || password) && (!password || password.length < 8 || password.length > 200)) throw new Error('La contraseña debe tener entre 8 y 200 caracteres')
  return { email, password }
}

export function validateWmsRole(body: Record<string, unknown>) {
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 50 || typeof body.description !== 'string' || body.description.length > 1000 || !Array.isArray(body.permissions)) throw new Error('Datos de rol inválidos')
  const allowed = new Set<string>(WMS_PERMISSIONS.map(([key]) => key))
  if (!body.permissions.every(p => typeof p === 'string' && allowed.has(p)) || !body.permissions.includes('almacen-lectura')) throw new Error('Seleccione permisos WMS válidos e incluya Consulta de almacén')
  return { name: body.name.trim(), description: body.description.trim(), permissions: [...new Set(body.permissions as string[])] }
}
