export const periods = {
  last_day: ['1D', 'vs. yesterday'],
  current_week: ['WTD', 'vs. start of week'],
  last_7_days: ['7D', 'vs. last week'],
  current_month: ['MTD', 'vs. start of month'],
  last_30_days: ['30D', 'vs. last month'],
  last_90_days: ['90D', 'vs. last quarter'],
  current_year: ['YTD', 'vs. start of year'],
  last_365_days: ['365D', 'vs. 1 year ago'],
  last_5_years: ['5Y', 'vs. 5 years ago'],
} as const
export type PeriodKey = keyof typeof periods

export const dateFormats = [
  ['MM-DD-YYYY','%m-%d-%Y'],['DD.MM.YYYY','%d.%m.%Y'],['DD-MM-YYYY','%d-%m-%Y'],
  ['YYYY-MM-DD','%Y-%m-%d'],['DD/MM/YYYY','%d/%m/%Y'],['YYYY/MM/DD','%Y/%m/%d'],
  ['MM/DD/YYYY','%m/%d/%Y'],['D/MM/YYYY','%e/%m/%Y'],['YYYY.MM.DD','%Y.%m.%d'],
] as const

export function displayDate(isoDate:string,format:string) {
  const [year,month,day] = isoDate.split('-')
  const parts = {Y:year,m:month,d:day,e:String(Number(day))}
  return format.replace(/%([Ymde])/g,(_,token:keyof typeof parts)=>parts[token])
}

export function periodKey(input: unknown): PeriodKey {
  return typeof input === 'string' && Object.hasOwn(periods, input) ? input as PeriodKey : 'last_30_days'
}

export function shiftDate(day: string, days: number) {
  const date = new Date(day + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function periodStart(day: string, key: PeriodKey) {
  if (key === 'current_month') return day.slice(0, 7) + '-01'
  if (key === 'current_year') return day.slice(0, 4) + '-01-01'
  if (key === 'current_week') {
    const weekday = new Date(day + 'T00:00:00Z').getUTCDay()
    return shiftDate(day, -((weekday + 6) % 7))
  }
  if (key === 'last_5_years') {
    const year = Number(day.slice(0, 4)) - 5
    const anniversary = String(year) + day.slice(4)
    return anniversary.endsWith('-02-29') ? String(year) + '-02-28' : anniversary
  }
  const days: Record<string, number> = { last_day: 1, last_7_days: 7, last_30_days: 30, last_90_days: 90, last_365_days: 365 }
  return shiftDate(day, -days[key])
}

export function periodDays(day: string, key: PeriodKey, interval = key === 'last_5_years' ? 7 : 1) {
  const start = periodStart(day, key)
  const days: string[] = []
  for (let cursor = start; cursor < day; cursor = shiftDate(cursor, interval)) days.push(cursor)
  return [...days, day]
}

export function monthlyObservationDates(start:string,end:string) {
  if (start>end) return []
  const dates = [start]
  let cursor = start
  for (;;) {
    const [year,month,day] = cursor.split('-').map(Number)
    const lastDay = new Date(Date.UTC(year,month+1,0)).getUTCDate()
    const next = new Date(Date.UTC(year,month,Math.min(day,lastDay))).toISOString().slice(0,10)
    if (next>=end) break
    dates.push(next)
    cursor=next
  }
  if (dates.at(-1)!==end) dates.push(end)
  return dates
}

export function latestOnOrBefore<T extends { date: string }>(history: readonly T[] | undefined, day: string) {
  if (!history) return undefined
  let low = 0, high = history.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (history[middle].date <= day) low = middle + 1
    else high = middle - 1
  }
  return history[high]
}
