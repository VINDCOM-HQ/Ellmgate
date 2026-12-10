const FORMULA_PREFIX = /^[=+\-@\t\r\uff1d\uff0b\uff0d\uff20]/
const HIDDEN_FORMULA = /^[\s\u0000-\u001f\u3000\ufeff]+[=+\-@\uff1d\uff0b\uff0d\uff20]/
const LINE_BREAK = /[\r\n]/
const STRAY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

export function neutraliseCsvFormula(value: string): string {
  const cleaned = value.replace(STRAY_CONTROL, "")
  const risky = FORMULA_PREFIX.test(cleaned) || HIDDEN_FORMULA.test(cleaned) || LINE_BREAK.test(cleaned)
  return risky ? `'${cleaned}` : cleaned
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
