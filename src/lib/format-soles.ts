// Formato único de montos en soles para Flota y Mantenimiento (antes había 9 copias con decimales distintos).
// Registros (OT, repuestos, documentos, proveedores, ficha): con céntimos. Tableros (indicadores y totales): sin céntimos.
// Un valor vacío se muestra como S/ 0.
const conCentimos = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const sinCentimos = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 0 })

export const money = (n: unknown) => `S/ ${conCentimos.format(Number(n || 0))}`
export const moneyRedondo = (n: unknown) => `S/ ${sinCentimos.format(Number(n || 0))}`
