import localization from '../../config/localization.workers.json'
import { defaultTimeZone } from '../models/application_record'

// The option lists and date data come from the pinned Rails language helper and I18n backend.
export const languageOptions = localization.languages.map(([label,value])=>({label,value}))

const zones = localization.timezones.flatMap(([label,value])=>value==='Asia/Bangkok' && label.endsWith(' Hanoi')
  ? [{label,value},{label:'(+07:00) Ho Chi Minh City',value:defaultTimeZone}]
  : [{label,value}])

export function timezoneOptions(selected: string) {
  if (zones.some(({value})=>value===selected)) return zones
  return [...zones,{label:selected.replaceAll('_',' '),value:selected}]
}

type DateTranslation = { pattern:string; '%B'?: (string|null)[]; '%b'?: (string|null)[]; '%A'?:string[]; '%a'?:string[] }
const dates: Record<string,DateTranslation> = localization.dates

export function validLocale(value:unknown): value is string {
  return typeof value==='string' && Object.hasOwn(dates,value)
}

export function displayLongDate(day:string, locale='en') {
  const translation = validLocale(locale) ? dates[locale] : dates.en
  const isoDate = day.slice(0,10)
  const [year,month,date] = isoDate.split('-')
  const weekday = new Date(isoDate+'T00:00:00Z').getUTCDay()
  const fields: Record<string,string|null|undefined> = {
    '%Y':year, '%m':month, '%d':date, '%-d':String(Number(date)), '%e':String(Number(date)).padStart(2,' '),
    '%B':translation['%B']?.[Number(month)], '%b':translation['%b']?.[Number(month)],
    '%A':translation['%A']?.[weekday], '%a':translation['%a']?.[weekday],
  }
  return translation.pattern.replace(/%-?[A-Za-z]/g, (token)=>fields[token]??token)
}
