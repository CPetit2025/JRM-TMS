// Períodos del reporte de toneladas recepcionadas y despachadas del APT (fechas YYYY-MM-DD, sin zona horaria)
export type TipoPeriodo = 'semanal' | 'quincenal' | 'mensual' | 'rango'
export interface Periodo { tipo: TipoPeriodo; desde: string; hasta: string; nombre: string }

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre']
const iso = (d: Date) => d.toISOString().slice(0, 10)
const utc = (s: string) => new Date(`${s}T00:00:00Z`)
const masDias = (s: string, n: number) => { const d = utc(s); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
const finMes = (a: number, m: number) => new Date(Date.UTC(a, m + 1, 0)).getUTCDate()
export const ddmm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`
const dias = (desde: string, hasta: string) => Math.round((utc(hasta).getTime() - utc(desde).getTime()) / 86_400_000) + 1

/** Rango libre de fechas (máximo 93 días, lo que acepta inv_reporte_tn) */
export const rango = (desde: string, hasta: string): Periodo => ({ tipo: 'rango', desde, hasta, nombre: 'Rango de fechas' })
export const rangoInvalido = (desde: string, hasta: string) => !desde || !hasta ? 'Elige las dos fechas.'
  : hasta < desde ? 'La fecha «Hasta» es anterior a «Desde».' : dias(desde, hasta) > 93 ? 'El rango puede tener como máximo 93 días.' : ''

/** Período del tipo pedido que contiene la fecha: semana de lunes a domingo, quincena 1–15 / 16–fin, mes calendario */
export function periodo(tipo: Exclude<TipoPeriodo, 'rango'>, fecha: string): Periodo {
  const d = utc(fecha), a = d.getUTCFullYear(), m = d.getUTCMonth(), dia = d.getUTCDate()
  const mm = String(m + 1).padStart(2, '0')
  if (tipo === 'semanal') {
    const desde = masDias(fecha, -((d.getUTCDay() + 6) % 7)), hasta = masDias(desde, 6)
    return { tipo, desde, hasta, nombre: `Semana del ${ddmm(desde)} al ${ddmm(hasta)}` }
  }
  if (tipo === 'quincenal') {
    const primera = dia <= 15
    const desde = `${a}-${mm}-${primera ? '01' : '16'}`, hasta = `${a}-${mm}-${primera ? '15' : finMes(a, m)}`
    return { tipo, desde, hasta, nombre: `${primera ? '1.ª' : '2.ª'} quincena de ${MESES[m]} ${a}` }
  }
  return { tipo, desde: `${a}-${mm}-01`, hasta: `${a}-${mm}-${finMes(a, m)}`, nombre: `${MESES[m][0].toUpperCase()}${MESES[m].slice(1)} ${a}` }
}

/** Período anterior (-1) o siguiente (+1) del mismo tipo; un rango se mueve por su misma cantidad de días */
export function mover(p: Periodo, paso: -1 | 1): Periodo {
  if (p.tipo === 'rango') { const n = dias(p.desde, p.hasta) * paso; return rango(masDias(p.desde, n), masDias(p.hasta, n)) }
  return periodo(p.tipo, paso < 0 ? masDias(p.desde, -1) : masDias(p.hasta, 1))
}

/** Los n períodos del tipo, del actual (el que contiene hoy) hacia atrás */
export function lista(tipo: Exclude<TipoPeriodo, 'rango'>, hoy: string, n: number) {
  const out = [periodo(tipo, hoy)]
  while (out.length < n) out.push(mover(out[out.length - 1], -1))
  return out
}

/** Texto del período con su rango («Noviembre 2026 · 01/11 al 30/11/2026») */
export const etiqueta = (p: Periodo) => p.tipo === 'semanal' ? p.nombre : `${p.nombre} · ${ddmm(p.desde).slice(0, 5)} al ${ddmm(p.hasta)}`

/** Período con que se compara: el anterior; si el actual sigue en curso, solo sus mismos primeros días, para comparar parejo */
export function anterior(p: Periodo, hoy: string): Periodo {
  const m = mover(p, -1)
  // un rango se nombra por sus fechas, para que la comparación diga contra qué días compara
  const a = m.tipo === 'rango' ? { ...m, nombre: `${ddmm(m.desde).slice(0, 5)} al ${ddmm(m.hasta)}` } : m
  if (p.hasta <= hoy || hoy < p.desde) return a
  const hasta = masDias(a.desde, dias(p.desde, hoy) - 1)
  return hasta >= a.hasta ? a : { ...a, hasta, nombre: `${a.nombre} (al ${ddmm(hasta).slice(0, 5)})` }
}

/** El detalle va por semana en el mes y en rangos de más de 16 días; si no, por día */
export const porSemana = (p: Periodo) => p.tipo === 'mensual' || (p.tipo === 'rango' && dias(p.desde, p.hasta) > 16)

/** Cortes del detalle: por día o por semana (lunes a domingo, recortada al período), según porSemana */
export function cortes(p: Periodo): Array<{ desde: string; hasta: string; nombre: string }> {
  const out: Array<{ desde: string; hasta: string; nombre: string }> = []
  if (!porSemana(p)) {
    for (let f = p.desde; f <= p.hasta; f = masDias(f, 1)) out.push({ desde: f, hasta: f, nombre: ddmm(f) })
    return out
  }
  for (let f = p.desde; f <= p.hasta;) {
    const s = periodo('semanal', f), hasta = s.hasta < p.hasta ? s.hasta : p.hasta  // semanas recortadas al período
    out.push({ desde: f, hasta, nombre: `${ddmm(f).slice(0, 5)} al ${ddmm(hasta).slice(0, 5)}` })
    f = masDias(hasta, 1)
  }
  return out
}
