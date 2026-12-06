const FORMULA_PREFIX = /^[=+\-@\t\r＝＋－＠]/

export function neutraliseCsvFormula(value: string): string {
  return FORMULA_PREFIX.test(value) ? `'${value}` : value
}

export function csvCell(value: string): string {
  const safe = neutraliseCsvFormula(value)
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function csvNumberCell(value: number | string): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? String(parsed) : "0"
}
