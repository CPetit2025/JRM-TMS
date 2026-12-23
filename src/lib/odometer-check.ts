/** Km de diferencia con el inicio de jornada a partir de los cuales se pide confirmar la salida. */
export const START_ODOMETER_TOLERANCE_KM = 50

/** Aviso (no bloquea) si la salida no cuadra con el odómetro de inicio de jornada del mismo día y unidad. */
export function startOdometerWarning(km: number, dayStart: number | null | undefined): string | null {
  if (!dayStart || !(dayStart > 0)) return null
  const diff = Math.round((km - dayStart) * 10) / 10
  if (diff >= 0 && diff <= START_ODOMETER_TOLERANCE_KM) return null
  const n = (value: number) => value.toLocaleString('es-PE')
  return `Escribiste ${n(km)} km, pero hoy iniciaste la jornada con ${n(dayStart)} km (${n(Math.abs(diff))} km ${diff < 0 ? 'menos' : 'más'}). Mira otra vez el tablero.`
}

const digits = (plate: string | null | undefined) => (plate || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
export const samePlate = (a: string | null | undefined, b: string | null | undefined) => !!digits(a) && digits(a) === digits(b)
