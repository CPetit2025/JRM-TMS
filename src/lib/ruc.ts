/** RUC peruano: 11 dígitos, prefijo válido y dígito verificador correcto (módulo 11). */
export function validRuc(ruc: string): boolean {
  if (!/^(10|15|16|17|20)\d{9}$/.test(ruc)) return false
  const sum = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((total, weight, i) => total + weight * Number(ruc[i]), 0)
  return (11 - (sum % 11)) % 10 === Number(ruc[10])
}
