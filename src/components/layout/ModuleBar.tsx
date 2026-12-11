'use client'

import Link from 'next/link'
import { useEffect, useMemo } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Forklift, Truck, Layers } from 'lucide-react'
import { usePermissions } from '@/hooks/usePermissions'
import { roleDeniesPath } from '@/lib/roles'
import { activeEntry, entryTabs, flatEntries, visibleSections } from '@/lib/nav/navConfig'
import { CLASS_LABELS, parseFleetClass, setFleetClass, useFleetClass, type FleetClassFilter } from '@/lib/fleet-class'

// Barra de la pantalla: pestañas entre pantallas unidas (Plan anual | Planes preventivos) y, en Flota y Mantenimiento,
// el selector Transporte / Equipos de almacén. El selector se recuerda por usuario y viaja en la dirección (?clase=).
const OPCIONES: Array<[FleetClassFilter, typeof Truck]> = [['TRANSPORTE', Truck], ['EQUIPOS', Forklift], ['TODOS', Layers]]

export function ModuleBar() {
  const { role, permissions, hasAccess } = usePermissions()
  const pathname = usePathname() || '/'
  const params = useSearchParams()
  const router = useRouter()
  const clase = useFleetClass()

  const entry = useMemo(() => activeEntry(flatEntries(visibleSections(hasAccess, href => roleDeniesPath(role, href, permissions))), pathname),
    [hasAccess, role, permissions, pathname])
  const tabs = entryTabs(entry)
  // El selector va en la pantalla misma, no en sus detalles (/mantenimiento/flota/[placa])
  const modo = entry && pathname === entry.item.href ? entry.item.clase : undefined

  // Un enlace con ?clase= fija la preferencia; sin él, la dirección no se toca.
  const enUrl = parseFleetClass(params.get('clase'))
  useEffect(() => { if (modo === 'filtro' && enUrl) setFleetClass(enUrl) }, [modo, enUrl])

  if (!tabs.length && !modo) return null
  const elegir = (v: FleetClassFilter) => {
    setFleetClass(v)
    const next = new URLSearchParams(params.toString()); next.set('clase', v.toLowerCase())
    router.replace(`${pathname}?${next.toString()}`, { scroll: false })
  }
  // Las pestañas llevan la clase elegida a la otra pantalla
  const conClase = (href: string, c?: string) => c === 'filtro' ? `${href}?clase=${clase.toLowerCase()}` : href

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      {tabs.length > 1 ? (
        <nav aria-label="Pantallas relacionadas" className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1">
          {tabs.map(t => {
            const on = t.href === entry?.item.href
            return <Link key={t.href} href={conClase(t.href, t.clase)} aria-current={on ? 'page' : undefined}
              className={`min-h-9 rounded-lg px-3 py-1.5 text-sm font-semibold ${on ? 'bg-[#2E2B28] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{t.label}</Link>
          })}
        </nav>
      ) : <span />}
      {modo === 'filtro' && (
        <div role="radiogroup" aria-label="Clase de unidades" className="flex gap-1 rounded-xl border border-slate-200 bg-white p-1">
          {OPCIONES.map(([v, Icon]) => (
            <button key={v} type="button" role="radio" aria-checked={clase === v} onClick={() => elegir(v)}
              title={v === 'TODOS' ? 'Ver transporte y equipos juntos' : `Ver solo ${CLASS_LABELS[v].toLowerCase()}`}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold ${clase === v ? 'bg-[#C9772E] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
              <Icon className="h-4 w-4" />{CLASS_LABELS[v]}
            </button>
          ))}
        </div>
      )}
      {modo === 'transporte' && (
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600">
          <Truck className="h-4 w-4" />Solo unidades de transporte
        </span>
      )}
    </div>
  )
}
