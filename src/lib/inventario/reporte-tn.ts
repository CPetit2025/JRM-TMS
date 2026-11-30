// Períodos del reporte de toneladas recepcionadas y despachadas del APT (fechas YYYY-MM-DD, sin zona horaria)
export type TipoPeriodo = 'semanal' | 'quincenal' | 'mensual'
export interface Periodo { tipo: TipoPeriodo; desde: string; hasta: string; nombre: string }

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre']
const iso = (d: Date) => d.toISOString().slice(0, 10)
const utc = (s: string) => new Date(`${s}T00:00:00Z`)
const masDias = (s: string, n: number) => { const d = utc(s); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
const finMes = (a: number, m: number) => new Date(Date.UTC(a, m + 1, 0)).getUTCDate()
export const ddmm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`

/** Período del tipo pedido que contiene la fecha: semana de lunes a domingo, quincena 1–15 / 16–fin, mes calendario */
export function periodo(tipo: TipoPeriodo, fecha: string): Periodo {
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

/** Período anterior (-1) o siguiente (+1) del mismo tipo */
export const mover = (p: Periodo, paso: -1 | 1) => periodo(p.tipo, paso < 0 ? masDias(p.desde, -1) : masDias(p.hasta, 1))

/** Cortes del detalle: por día en la semana y la quincena; por semana (lunes a domingo, recortada al mes) en el mes */
export function cortes(p: Periodo): Array<{ desde: string; hasta: string; nombre: string }> {
  const out: Array<{ desde: string; hasta: string; nombre: string }> = []
  if (p.tipo !== 'mensual') {
    for (let f = p.desde; f <= p.hasta; f = masDias(f, 1)) out.push({ desde: f, hasta: f, nombre: ddmm(f) })
    return out
  }
  for (let f = p.desde; f <= p.hasta;) {
    const s = periodo('semanal', f), hasta = s.hasta < p.hasta ? s.hasta : p.hasta
    out.push({ desde: f, hasta, nombre: `${ddmm(f).slice(0, 5)} al ${ddmm(hasta).slice(0, 5)}` })
    f = masDias(hasta, 1)
  }
  return out
}
