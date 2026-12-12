'use client'

import { createElement, useCallback, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { usePermissions } from '@/hooks/usePermissions'
import { canOpenPath } from '@/lib/nav/web-access'

// Direcciones de un registro exacto del módulo Flota y Mantenimiento. Las usan las tablas, la ficha Flota 360°,
// Soporte y las notificaciones (notif_list arma las mismas, ver onprem/parches/enlaces-notificaciones.sql).
export const FALLAS_PATH = '/mantenimiento/fallas'
export const OT_PATH = '/mantenimiento/gestor-ot'
export const FICHA_PATH = '/mantenimiento/flota'
export const PROVEEDORES_PATH = '/mantenimiento/proveedores'
export const fallaHref = (id: string) => `${FALLAS_PATH}?falla=${encodeURIComponent(id)}`
export const otHref = (id: string) => `${OT_PATH}?ot=${encodeURIComponent(id)}`
export const fichaHref = (plate: string) => `${FICHA_PATH}/${encodeURIComponent(plate)}`

// Acciones desde la ficha Flota 360°: abren el formulario de la pantalla con la unidad ya elegida. ?clase= pone el
// selector del módulo en la clase de la unidad, para que aparezca en las listas de unidades de esos formularios.
export const ACCION_PATHS = { falla: FALLAS_PATH, ot: OT_PATH, inspeccion: '/mantenimiento/checklists', documento: '/mantenimiento/documentos', neumaticos: '/mantenimiento/neumaticos' } as const
const ACCION_PARAM = { falla: 'registrar', ot: 'nueva', inspeccion: 'inspeccionar', documento: 'documento', neumaticos: 'placa' } as const
export const accionHref = (accion: keyof typeof ACCION_PATHS, plate: string, clase?: string) =>
  `${ACCION_PATHS[accion]}?${ACCION_PARAM[accion]}=${encodeURIComponent(plate)}${clase ? `&clase=${clase.toLowerCase()}` : ''}`

/** ¿El usuario puede abrir esta pantalla? Misma regla que el proxy y el menú; sin permiso se muestra texto, no enlace. */
export function useCanOpen() {
  const { role, permissions, isLoaded } = usePermissions()
  return useCallback((path: string) => isLoaded && canOpenPath(role, permissions, path), [role, permissions, isLoaded])
}

/**
 * Abre el registro pedido en la dirección (?falla=, ?ot=) cuando ya cargaron los datos y luego quita el parámetro,
 * para que «Actualizar» o cerrar el detalle no lo vuelvan a abrir. Reacciona también si se llega con un id nuevo
 * estando ya en la página (la campana navega con router.push y la página no se vuelve a montar).
 */
export function useOpenFromUrl(param: string, ready: boolean, open: (id: string) => void) {
  const id = useSearchParams().get(param)
  const handled = useRef<string | null>(null)
  const openRef = useRef(open)
  useEffect(() => { openRef.current = open })
  useEffect(() => {
    if (!id) { handled.current = null; return }
    if (!ready || handled.current === id) return
    handled.current = id
    openRef.current(id)
    const url = new URL(window.location.href)
    url.searchParams.delete(param)
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [param, ready, id])
}

/** Enlace si el usuario puede abrir el destino; si no, el mismo texto sin enlace (evita mandarlo a «sin acceso»). */
export function MaybeLink({ href, can, className, plainClassName, title, onClick, children }: {
  href: string; can: boolean; className?: string; plainClassName?: string; title?: string
  onClick?: (e: React.MouseEvent) => void; children: React.ReactNode
}) {
  return can
    ? createElement(Link, { href, className, title, onClick }, children)
    : createElement('span', { className: plainClassName }, children)
}
