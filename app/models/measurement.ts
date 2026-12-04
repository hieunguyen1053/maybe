export function formatMeasurement(value: unknown, rawUnit: unknown) {
  if ((typeof value !== 'string' || !value.trim()) && typeof value !== 'number') return null
  const amount = Number(value)
  const unit = String(rawUnit).trim().toLowerCase()
  return Number.isFinite(amount) && ['mi','km','sqft','sqm'].includes(unit) ? `${Math.trunc(amount)} ${unit}` : null
}
