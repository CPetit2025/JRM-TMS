import type { InvContratoLineas, InvContratoProducto, InvStockRow } from './types'

// Avance del contrato por ítem: contrato, despachado, saldo, stock del APT por bodega y lo que falta producir
export type AvanceFila = {
  lote: string; item: string; producto: string; glosa: string | null; unidad: string | null; familia: string; subfamilia: string
  peso: number | null; pesoFuente: 'ERP' | 'ERP/100' | 'APT' | null; unidadDistinta: boolean
  contratado: number; despachado: number; saldo: number; apt: [number, number, number]; enApt: number; porProducir: number
  avance: number; estado: 'COMPLETO' | 'PARCIAL' | 'PENDIENTE'
}
export const BODEGAS = ['647', '540', 'ST'] as const
export const SIN_FAMILIA = 'Sin familia'
const PESO_MAX_PERNERIA = 0.5

const same = (a: string | null, b: string | null) => (a ?? '').trim().toUpperCase() === (b ?? '').trim().toUpperCase()

/** El stock de un ID compartido por varios ítems se asigna a los ítems con saldo en su orden (647, luego 540 y ST),
 *  así no se cuenta dos veces. Si el APT lleva el ID en otra unidad (CIEN vs UND) no se asigna y se avisa. */
export function buildAvance(lineas: InvContratoLineas['lineas'], productos: InvContratoProducto[]): AvanceFila[] {
  const left = new Map(productos.map(p => [p.producto, { p, b: [p.stock_647, p.stock_540, p.stock_st] }]))
  return lineas.map(l => {
    const s = left.get(l.producto)
    const unidadDistinta = !!s && !!s.p.unidad && !!l.unidad && !same(s.p.unidad, l.unidad)
    const saldo = Math.max(0, l.pendiente)
    const apt: [number, number, number] = [0, 0, 0]
    if (s && !unidadDistinta) {
      let need = saldo
      for (let i = 0; i < 3 && need > 0; i++) { const t = Math.min(need, s.b[i]); apt[i] = t; s.b[i] -= t; need -= t }
    }
    const enApt = apt[0] + apt[1] + apt[2]
    // Peso: unitario del ERP; si falta, el promedio del ID en el APT (misma unidad)
    const pApt = s && !unidadDistinta ? (s.p.ingresado > 0 ? s.p.ingresado_kg / s.p.ingresado : s.p.stock > 0 ? s.p.stock_kg / s.p.stock : 0) : 0
    // En pernería el ERP a veces da el peso por ciento con la unidad UND (perno 3/8" x 4": 5,6 kg): se lleva a kg por unidad
    // shortcut: umbral fijo de 0,5 kg/und para pernería, revisar si el ERP corrige el peso o aparece pernería pesada real
    const porCiento = (l.familia ?? '').toUpperCase() === 'PERNERIA' && same(l.unidad, 'UND') && !!l.peso_unit && Number(l.peso_unit) > PESO_MAX_PERNERIA
    const peso = l.peso_unit && l.peso_unit > 0 ? Number(l.peso_unit) / (porCiento ? 100 : 1) : pApt > 0 ? pApt : null
    return {
      lote: l.documento, item: l.item, producto: l.producto, glosa: l.glosa, unidad: l.unidad, familia: l.familia || SIN_FAMILIA, subfamilia: l.subfamilia || SIN_FAMILIA,
      peso, pesoFuente: l.peso_unit && l.peso_unit > 0 ? (porCiento ? 'ERP/100' : 'ERP') : pApt > 0 ? 'APT' : null, unidadDistinta,
      contratado: l.contratado, despachado: l.despachado, saldo, apt, enApt, porProducir: Math.max(0, saldo - enApt),
      avance: l.contratado > 0 ? Math.min(1, l.despachado / l.contratado) : 0,
      estado: saldo <= 0 ? 'COMPLETO' : l.despachado > 0 ? 'PARCIAL' : 'PENDIENTE',
    }
  })
}

export const tn = (q: number, peso: number | null) => (peso ? (q * peso) / 1000 : 0)

// unidad: la común a todas las filas, o null si se mezclan (entonces las sumas en cantidad no se muestran)
export type AvanceTotal = { n: number; sinPeso: number; unidad: string | null; mixta: boolean; contratado: number; despachado: number; saldo: number; apt: number[]; porProducir: number
  tContratado: number; tDespachado: number; tSaldo: number; tApt: number[]; tPorProducir: number }
export function totalAvance(rows: AvanceFila[]): AvanceTotal {
  const us = new Set(rows.map(r => (r.unidad ?? '').trim().toUpperCase()))
  const t: AvanceTotal = { n: rows.length, sinPeso: 0, unidad: us.size === 1 ? [...us][0] || null : null, mixta: us.size > 1, contratado: 0, despachado: 0, saldo: 0, apt: [0, 0, 0], porProducir: 0, tContratado: 0, tDespachado: 0, tSaldo: 0, tApt: [0, 0, 0], tPorProducir: 0 }
  for (const r of rows) {
    if (!r.peso) t.sinPeso++
    t.contratado += r.contratado; t.despachado += r.despachado; t.saldo += r.saldo; t.porProducir += r.porProducir
    t.tContratado += tn(r.contratado, r.peso); t.tDespachado += tn(r.despachado, r.peso); t.tSaldo += tn(r.saldo, r.peso); t.tPorProducir += tn(r.porProducir, r.peso)
    for (let i = 0; i < 3; i++) { t.apt[i] += r.apt[i]; t.tApt[i] += tn(r.apt[i], r.peso) }
  }
  return t
}

export type AvanceFiltro = { q: string; soloSaldo: boolean; lotes: string[]; familias: string[]; subfamilia: string; estado: string; bodega: string; situacion: string; min: string; max: string }
export const FILTRO_INICIAL: AvanceFiltro = { q: '', soloSaldo: true, lotes: [], familias: [], subfamilia: '', estado: '', bodega: '', situacion: '', min: '', max: '' }
export function filtrarAvance(rows: AvanceFila[], f: AvanceFiltro): AvanceFila[] {
  const q = f.q.trim().toLowerCase()
  return rows.filter(r => (!f.soloSaldo || r.saldo > 0)
    && (!q || `${r.item} ${r.producto} ${r.glosa ?? ''}`.toLowerCase().includes(q))
    && (!f.lotes.length || f.lotes.includes(r.lote))
    && (!f.familias.length || f.familias.includes(r.familia)) && (!f.subfamilia || r.subfamilia === f.subfamilia)
    && (!f.estado || r.estado === f.estado)
    && (!f.bodega || (f.bodega === 'NINGUNA' ? r.enApt === 0 : r.apt[BODEGAS.indexOf(f.bodega as typeof BODEGAS[number])] > 0))
    && (!f.situacion || (f.situacion === 'LISTO' ? r.saldo > 0 && r.porProducir === 0 : f.situacion === 'PRODUCIR' ? r.porProducir > 0 : !r.peso))
    && (f.min === '' || r.avance * 100 >= Number(f.min)) && (f.max === '' || r.avance * 100 <= Number(f.max)))
}

// Stock por lote con sus ítems del contrato (modal de la lista de Contratos / OT)
type Linea = InvContratoLineas['lineas'][number]
export type StockItemFila = InvStockRow & { items: string; despachado: number | null; pendiente: number | null; ultimo_despacho: string | null }

// Como erp_doc_key: 16188-S001 = 16188-S1 (se conserva la letra final del lote, 16188-S001D)
const docKey = (s: string | null) => (s ?? '').trim().toUpperCase().replace(/^(\d+)-([A-Z])0*(\d)/, '$1-$2$3')
/** Ítems del contrato de cada fila de stock: mismo producto y el documento más largo que empieza el lote
 *  (16188-S002 antes que 16188); sin coincidencia de lote, todos los ítems del producto. */
export function conItems(filas: InvStockRow[], lineas: Linea[]): StockItemFila[] {
  return filas.map(f => {
    const delProd = lineas.filter(l => l.producto === f.producto)
    const lote = docKey(f.lote)
    const pref = delProd.filter(l => { const d = docKey(l.documento); return !!d && lote.startsWith(d) && !/\d/.test(lote[d.length] ?? '') })
    const largo = Math.max(0, ...pref.map(l => l.documento.length))
    const ls = pref.length ? pref.filter(l => l.documento.length === largo) : delProd
    return { ...f, items: [...new Set(ls.map(l => l.item))].join(', '),
      despachado: ls.length ? ls.reduce((t, l) => t + l.despachado, 0) : null,
      pendiente: ls.length ? ls.reduce((t, l) => t + Math.max(0, l.pendiente), 0) : null,
      ultimo_despacho: ls.map(l => l.ultimo_despacho).filter((d): d is string => !!d).sort().pop() ?? null }
  })
}

// Candidatos a sincerar (stock que quizá ya no existe físicamente): señales sobre los datos que la lista ya carga
const UN_ANIO = 365
export function motivosSincerar(c: { despachado_kg: number; ingresado_kg: number; avance_pct: number | null; dias_stock: number | null
  ultimo_ingreso: string | null; ultima_salida: string | null }, stock: number, corte: string | null | undefined): string[] {
  if (stock <= 0) return []
  const m: string[] = []
  if (c.despachado_kg > c.ingresado_kg) m.push('Despachado > ingresado')
  if ((c.avance_pct ?? 0) >= 100) m.push('Avance 100 %')
  const last = [c.ultimo_ingreso, c.ultima_salida].filter((d): d is string => !!d).sort().pop()
  const ref = corte ? Date.parse(corte) : Date.now()
  // Sin fechas: stock sin movimientos en los datos (p. ej. solo saldo inicial); antigüedad desconocida
  if (!last) m.push('Sin movimientos registrados')
  else if ((ref - Date.parse(last)) / 86400000 > UN_ANIO) m.push('Sin movimiento > 1 año')
  else if ((c.dias_stock ?? 0) > UN_ANIO) m.push('Stock > 1 año')
  return m
}
