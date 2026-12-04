import { date, pageParams } from '../../../models/application_record'
export { railsNumericAmount as apiAmount } from '../../../models/entry_search'

function integerPrefix(value?:string) {
  const prefix = /^[+-]?\d(?:_?\d)*/.exec(value?.trim()??'')?.[0]
  return prefix?.replaceAll('_','')??'0'
}

export function apiScalarQuery(parameters:Record<string,string[]>) {
  return Object.fromEntries(Object.entries(parameters).map(([key,values])=>[key,values.at(-1)??'']))
}

export function apiPageParams(query:Record<string,string>) {
  return pageParams({page:integerPrefix(query.page),per_page:integerPrefix(query.per_page)})
}

export function blankApiValue(value:unknown) {
  return value===null || value===undefined || value===false ||
    (typeof value==='string' && !value.trim()) || (Array.isArray(value) && !value.length)
}

const months = ['january','february','march','april','may','june','july','august','september','october','november','december']
const weekdayPrefix = /^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?),?\s+/i

export function apiDate(value:unknown) {
  if (typeof value!=='string') return undefined
  const raw = value.trim().replace(weekdayPrefix,'').replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi,'$1')
  const currentYear=String(new Date().getUTCFullYear())
  const isoWeek = /^(\d{4})-?W(\d{2})(?:-?([1-7]))?$/i.exec(raw)
  if (isoWeek) return isoWeekDate(Number(isoWeek[1]),Number(isoWeek[2]),Number(isoWeek[3]??1))
  const ordinal = /^(\d{4})-(\d{3})$/.exec(raw)
  if (ordinal) return ordinalDate(Number(ordinal[1]),Number(ordinal[2]))
  const yearSlashMonth = /^(\d{4})\/(\d{1,2})$/.exec(raw)
  if (yearSlashMonth) {
    try { return date(`${yearSlashMonth[1]}-${yearSlashMonth[2].padStart(2,'0')}-01`) }
    catch { return undefined }
  }
  const monthSlashYear = /^(\d{1,2})\/(\d{4})$/.exec(raw)
  if (monthSlashYear) {
    try { return date(`${monthSlashYear[2]}-${monthSlashYear[1].padStart(2,'0')}-01`) }
    catch { return undefined }
  }
  const yearlessSlash = /^(\d{1,2})\/(\d{1,2})$/.exec(raw)
  if (yearlessSlash) {
    try { return date(`${currentYear}-${yearlessSlash[1].padStart(2,'0')}-${yearlessSlash[2].padStart(2,'0')}`) }
    catch { return undefined }
  }
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw)
  const yearFirst = /^(\d{1,4})([-/.])(\d{1,2})\2(\d{1,2})(?:[T ]\d{2}:\d{2}.*)?$/i.exec(raw)
  const dayFirst = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?:[T ]\d{2}:\d{2}.*)?$/i.exec(raw)
  let year:string, month:string, day:string
  if (compact) [,year,month,day] = compact
  else if (yearFirst) {
    [,year,,month,day] = yearFirst
    year=expandDateYear(year)
  }
  else if (dayFirst) [,day,,month,year] = dayFirst
  else {
    const namedDay = /^(\d{1,2})[ -]([a-z]+)[ ,\-]+(\d{1,4})$/i.exec(raw)
    const namedMonth = /^([a-z]+)[ -](\d{1,2})[ ,\-]+(\d{1,4})$/i.exec(raw)
    const namedYear = /^(\d{4})[ ,\-]+([a-z]+)[ ,\-]+(\d{1,2})$/i.exec(raw)
    const namedYearMonth = /^(\d{4})[ ,\-]+([a-z]+)$/i.exec(raw)
    const namedMonthYear = /^([a-z]+)[ ,\-]+(\d{4})$/i.exec(raw)
    const namedDayYearless = /^(\d{1,2})[ -]([a-z]+)$/i.exec(raw)
    const namedMonthDayYearless = /^([a-z]+)[ -](\d{1,2})$/i.exec(raw)
    if (!namedDay && !namedMonth && !namedYear && !namedYearMonth && !namedMonthYear && !namedDayYearless && !namedMonthDayYearless) return undefined
    const word = (namedDay?.[2]??namedMonth?.[1]??namedYear?.[2]??namedYearMonth?.[2]??namedMonthYear?.[1]??namedDayYearless?.[2]??namedMonthDayYearless?.[1]??'').toLowerCase()
    const index = months.findIndex((name)=>word===name||word===name.slice(0,3))
    if (index<0) return undefined
    month = String(index+1)
    const monthHasNoExplicitDay=Boolean(namedYearMonth||namedMonthYear)
    day = namedDay?.[1]??namedMonth?.[2]??namedYear?.[3]??(monthHasNoExplicitDay?'1':namedDayYearless?.[1]??namedMonthDayYearless?.[2]??'1')
    year = namedDay?.[3]??namedMonth?.[3]??namedYear?.[1]??namedYearMonth?.[1]??namedMonthYear?.[2]??currentYear
    year=expandDateYear(year)
  }
  try { return date(`${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`) } catch { return undefined }
}

function ordinalDate(year:number,dayOfYear:number) {
  const leap=year%4===0&&(year%100!==0||year%400===0)
  if(!Number.isInteger(year)||year<1||year>9999||!Number.isInteger(dayOfYear)||dayOfYear<1||dayOfYear>(leap?366:365)) return undefined
  try { return date(utcDate(year,0,dayOfYear).toISOString().slice(0,10)) } catch { return undefined }
}

function isoWeekDate(year:number,week:number,weekday:number) {
  const leap=year%4===0&&(year%100!==0||year%400===0)
  if(!Number.isInteger(year)||year<1||year>9999||!Number.isInteger(weekday)||weekday<1||weekday>7) return undefined
  const jan1Weekday=utcDate(year,0,1).getUTCDay()
  const weeksInYear=jan1Weekday===4||(leap&&jan1Weekday===3)?53:52
  if(!Number.isInteger(week)||week<1||week>weeksInYear) return undefined
  const jan4=utcDate(year,0,4)
  const mondayOffset=(jan4.getUTCDay()+6)%7
  const day=new Date(jan4.getTime()-mondayOffset*86_400_000+((week-1)*7+weekday-1)*86_400_000).toISOString().slice(0,10)
  try { return date(day) } catch { return undefined }
}

function utcDate(year:number,month:number,day:number) {
  const value=new Date(0)
  value.setUTCHours(0,0,0,0)
  value.setUTCFullYear(year,month,day)
  return value
}

function expandDateYear(value:string) {
  if(value.length>=3) return value.padStart(4,'0')
  // Match Ruby Date.parse's two-digit year window.
  const year=Number(value)
  return String(year<=68?2000+year:1900+year)
}
