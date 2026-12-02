import { defaultTimeZone, first } from '../../models/application_record'
import type { AppContext } from '../application_controller'

type Revision = { revision:number; updated_at:string|null; family_id:string; currency:string; timezone:string; locale:string }

async function chartRevision(c: AppContext) {
  const state = (await first<Revision>(c.env.DB,`SELECT l.revision,l.updated_at,f.family_id,f.currency,f.timezone,f.locale
    FROM ledger_revision l CROSS JOIN family_preferences f WHERE l.id=1 AND f.id=1`))!
  const timeZone = state.timezone || defaultTimeZone
  const formatter = new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
  function calendarDay(instant: number) {
    const parts = formatter.formatToParts(instant)
    return ['year','month','day'].map((field)=>parts.find((part)=>part.type===field)?.value).join('-')
  }
  const now = Date.now()
  const day = calendarDay(now)
  const version = JSON.stringify([state.family_id,state.revision,state.updated_at,state.currency,timeZone,state.locale,day])
  return { ...state, version, day, now, calendarDay }
}

function modifiedTime(state: Awaited<ReturnType<typeof chartRevision>>) {
  const changed = Date.parse(state.updated_at ?? '')
  if (Number.isFinite(changed) && state.calendarDay(changed)===state.day) return Math.floor(changed/1000)*1000

  // Find the start of the local chart day without assuming a fixed UTC offset.
  let start = Date.parse(`${state.day}T00:00:00Z`)/1000 - 86400
  let end = Math.floor(state.now/1000)
  while (start < end) {
    const middle = Math.floor((start+end)/2)
    if (state.calendarDay(middle*1000)<state.day) start = middle+1
    else end = middle
  }
  return start*1000
}

export async function cachedSparkline(c:AppContext,key:string,render:(state:Revision)=>Promise<string>) {
  const state = await chartRevision(c)
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['sparkline-v2',key,state.version])))
  const etag = `W/"${Array.from(new Uint8Array(digest),(byte)=>byte.toString(16).padStart(2,'0')).join('')}"`
  const modified = modifiedTime(state)
  const ifNoneMatch = c.req.header('If-None-Match')
  const ifModifiedSince = Date.parse(c.req.header('If-Modified-Since') ?? '')
  const dateMatches = ifModifiedSince>=modified
  // Rails also applies Rack's exact ETag match after the controller checks a list of validators.
  const fresh = ifNoneMatch===undefined ? dateMatches : ifNoneMatch===etag || (
    (!Number.isFinite(ifModifiedSince)||dateMatches) && ifNoneMatch.split(',').some((tag)=>tag.trim()===etag||tag.trim()==='*')
  )

  function cacheHeaders() {
    c.header('Cache-Control','max-age=0, private, must-revalidate')
    c.header('Vary','Cookie')
    c.header('ETag',etag)
    c.header('Last-Modified',new Date(modified).toUTCString())
  }

  if (fresh) {
    cacheHeaders()
    return c.body(null,304)
  }

  const html = await render(state)
  if ((await chartRevision(c)).version===state.version) cacheHeaders()
  else c.header('Cache-Control','no-store')
  return c.html(html)
}
