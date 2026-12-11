'use client'

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { createClient } from '@/lib/supabase/client'

// Clase de activo: un solo maestro de unidades (vehicles), pero transporte y equipos de almacén no se mezclan en las
// listas de Flota y Mantenimiento. Esta es la única regla del frontend; la base usa la misma lista de equipos en
// check_asset_eligibility y el pre uso (parche onprem/parches/tipo-equipos.sql).
export type AssetClass = 'TRANSPORTE' | 'EQUIPOS'
export type FleetClassFilter = AssetClass | 'TODOS'

export const VEHICLE_TYPE_LABELS: Record<string, string> = {
  CAMION: 'Camión', CAMIONETA: 'Camioneta', FURGON: 'Furgón', TRAILER: 'Tráiler', TRACTO: 'Tracto', SEMIRREMOLQUE: 'Semirremolque',
  MONTACARGAS: 'Montacargas', APILADOR: 'Apilador', TRANSPALETA: 'Transpaleta', PLATAFORMA: 'Plataforma elevadora',
  OTRO: 'Otro (sin clasificar)',
}
export const TRANSPORT_TYPES = ['CAMION', 'CAMIONETA', 'FURGON', 'TRAILER', 'TRACTO', 'SEMIRREMOLQUE'] as const
export const EQUIPMENT_TYPES = ['MONTACARGAS', 'APILADOR', 'TRANSPALETA', 'PLATAFORMA', 'ELEVADOR'] as const
export const CLASS_LABELS: Record<FleetClassFilter, string> = { TRANSPORTE: 'Transporte', EQUIPOS: 'Equipos de almacén', TODOS: 'Todos' }

const norm = (t?: string | null) => (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')
export const isEquipmentType = (t?: string | null) => (EQUIPMENT_TYPES as readonly string[]).includes(norm(t))
// «OTRO» queda en transporte, como lo trata la base (exige SOAT y revisión técnica): hay que clasificarlo en el maestro.
export const assetClassOf = (t?: string | null): AssetClass => isEquipmentType(t) ? 'EQUIPOS' : 'TRANSPORTE'
export const matchesClass = (t: string | null | undefined, f: FleetClassFilter) => f === 'TODOS' || assetClassOf(t) === f

// Preferencia por usuario (este navegador). La dirección (?clase=) manda al abrir un enlace.
const KEY = 'jrm.flota.clase.v1'
let current: FleetClassFilter = 'TRANSPORTE'
let loaded = false
const listeners = new Set<() => void>()
const valid = (v: unknown): v is FleetClassFilter => v === 'TRANSPORTE' || v === 'EQUIPOS' || v === 'TODOS'
function load() {
  if (loaded || typeof window === 'undefined') return
  loaded = true
  try { const v = localStorage.getItem(KEY); if (valid(v)) current = v } catch { /* sin almacenamiento */ }
}
export function setFleetClass(v: FleetClassFilter) {
  load(); if (v === current) return
  current = v
  try { localStorage.setItem(KEY, v) } catch { /* ignore */ }
  listeners.forEach(l => l())
}
export function parseFleetClass(v: string | null | undefined): FleetClassFilter | null {
  const u = (v || '').toUpperCase()
  return valid(u) ? u : null
}
export function useFleetClass(): FleetClassFilter {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, () => { load(); return current }, () => 'TRANSPORTE')
}

// Tipo por placa, para pantallas cuyos registros solo traen la placa (fallas, OT, planes, neumáticos…).
// Se vuelve a leer al regresar a la ventana y tras guardar una unidad (invalidateVehicleTypes), así un cambio de tipo
// en Flota 360° se refleja sin recargar. Si la lectura falla no se oculta nada (typesCache sigue en null).
const plateKey = (p: string) => p.toUpperCase().replace(/[\s-]/g, '')
let typesPromise: Promise<void> | null = null
let typesCache: Map<string, string> | null = null
let platesCache: Array<[string, string]> = [] // placa tal cual (para RPC con p_plates) y su tipo
const typeListeners = new Set<() => void>()
function loadTypes() {
  if (typesPromise) return typesPromise
  typesPromise = (async () => {
    const { data, error } = await createClient().from('vehicles').select('plate, type').range(0, 9999)
    if (error) throw error
    const m = new Map<string, string>()
    for (const r of (data || []) as Array<{ plate: string | null; type: string | null }>) if (r.plate) m.set(plateKey(r.plate), r.type || '')
    platesCache = ((data || []) as Array<{ plate: string | null; type: string | null }>).filter(r => r.plate).map(r => [r.plate as string, r.type || ''])
    typesCache = m; typeListeners.forEach(l => l())
  })().catch(() => { typesPromise = null })
  return typesPromise
}
export function invalidateVehicleTypes() { typesPromise = null; void loadTypes() }
export function useVehicleTypes(): Map<string, string> | null {
  const m = useSyncExternalStore(cb => { typeListeners.add(cb); return () => { typeListeners.delete(cb) } }, () => typesCache, () => null)
  useEffect(() => {
    void loadTypes()
    const onFocus = () => invalidateVehicleTypes()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  return m
}

/** Filtro por clase para registros con placa: `fc.byPlate(plate)`; con tipo conocido: `fc.byType(type)`.
 *  Mientras cargan los tipos (o si no se pudieron leer) no oculta nada. Un registro sin placa (plan genérico,
 *  neumático en almacén) aparece en todas las clases; una placa que no está en el maestro solo en «Todos». */
export function useFleetClassFilter() {
  const clase = useFleetClass()
  const types = useVehicleTypes()
  return useMemo(() => ({
    clase,
    ready: types !== null,
    byType: (t: string | null | undefined) => matchesClass(t, clase),
    /** Placas de la clase, para indicadores calculados en la base (p_plates). null = toda la flota («Todos» o tipos aún sin leer). */
    plates: clase === 'TODOS' || !types ? null : platesCache.filter(([, t]) => matchesClass(t, clase)).map(([p]) => p),
    byPlate: (plate: string | null | undefined) => {
      if (clase === 'TODOS' || !types || !plate?.trim()) return true
      const t = types.get(plateKey(plate))
      return t !== undefined && matchesClass(t, clase)
    },
  }), [clase, types])
}
