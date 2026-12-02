const repository = 'maybe-finance/maybe'
export const releaseNotesUrl = `https://github.com/${repository}/releases`
const releaseApi = `https://api.github.com/repos/${repository}/releases?per_page=1`
const avatarUrl = 'https://github.com/maybe-finance.png'

export type ReleaseNotes = {
  name:string; username:string; avatar:string|null; publishedAt:string|null; body:string|null
}

type ReleaseResponse = { name?:unknown; tag_name?:unknown; published_at?:unknown; body_html?:unknown;
  author?:{login?:unknown;avatar_url?:unknown}|null }

function httpsUrl(value:unknown,base?:string) {
  if (typeof value!=='string' || !value.trim()) return null
  try {
    const url = new URL(value,base)
    return url.protocol==='https:' && !url.username && !url.password ? url.href : null
  } catch { return null }
}

const releaseTags = new Set(('a b blockquote br caption code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img '+
  'li ol p path pre s source span strong sub summary sup svg table tbody td th thead tr ul video').split(' '))
const tagAttributes:Record<string,string[]> = {
  a:['href'], img:['src','alt','width','height'], video:['src','poster','controls','muted','loop','playsinline','width','height'],
  source:['src','type'], details:['open'], ol:['start'], td:['align','colspan','rowspan'], th:['align','colspan','rowspan'],
  svg:['viewbox','width','height','aria-hidden'],path:['d','fill','fill-rule','clip-rule'],
}
const releaseClasses = new Set(['dropdown-caret','octicon','user-mention'])
const urlAttributes = new Set(['href','poster','src'])

function releaseHtml(body:string) {
  return new HTMLRewriter().on('*',{element(element) {
    const tag = element.tagName.toLowerCase()
    if (!releaseTags.has(tag)) { element.remove(); return }
    const allowed = tagAttributes[tag]??[]
    for (const [name,value] of Array.from(element.attributes)) {
      if (name==='class') {
        const kept = value.split(/\s+/).filter((part)=>releaseClasses.has(part)).join(' ')
        if (kept) element.setAttribute(name,kept)
        else element.removeAttribute(name)
      } else if (name!=='title' && !allowed.includes(name.toLowerCase())) element.removeAttribute(name)
      else if (urlAttributes.has(name)) {
        const url = httpsUrl(value,releaseNotesUrl)
        if (url) {
          if (url!==value) element.setAttribute(name,url)
        } else element.removeAttribute(name)
      }
    }
    if (tag==='video') element.setAttribute('preload','none')
  }}).transform(new Response(body,{headers:{'Content-Type':'text/html; charset=utf-8'}})).text()
}

export async function latestReleaseNotes(origin:string):Promise<ReleaseNotes|null> {
  const key = new Request(new URL('/__cache/github-release-notes',origin))
  try {
    const existing = await caches.default.match(key)
    if (existing) return await existing.json<ReleaseNotes>()
  } catch { /* Release notes are also available when edge caching is unavailable. */ }
  try {
    const response=await fetch(releaseApi,{redirect:'manual',signal:AbortSignal.timeout(4000),headers:{
      Accept:'application/vnd.github.full+json','X-GitHub-Api-Version':'2026-03-10','User-Agent':'iFinance',
    }})
    if (!response.ok) {
      console.warn('GitHub release notes request failed',response.status)
      return null
    }
    const releases=await response.json<ReleaseResponse[]>()
    if (!Array.isArray(releases) || !releases[0]) return null
    const release=releases[0]
    const username=release.author?.login
    const published=typeof release.published_at==='string'?new Date(release.published_at):null
    const body=typeof release.body_html==='string'&&release.body_html ? await releaseHtml(release.body_html):null
    const notes:ReleaseNotes={
      name:typeof release.name==='string'&&release.name ? release.name:typeof release.tag_name==='string' ? release.tag_name:'Release notes',
      username:typeof username==='string'&&/^[\w-]+(?:\[bot\])?$/.test(username) ? username:'maybe-finance',
      avatar:httpsUrl(release.author?.avatar_url),
      publishedAt:published && Number.isFinite(published.getTime()) ? published.toISOString():null,
      body,
    }
    // GitHub signs attachment URLs with a much shorter lifetime than the release text.
    const maxAge=body?.includes('private-user-images.githubusercontent.com')?120:7200
    try { await caches.default.put(key,Response.json(notes,{headers:{'Cache-Control':`public, max-age=${maxAge}`}})) }
    catch { /* The current request can render the release without the cache. */ }
    return notes
  } catch (error) {
    console.warn('GitHub release notes unavailable',error instanceof Error?error.message:String(error))
    return null
  }
}

export function unavailableReleaseNotes(day:string):ReleaseNotes {
  return {name:'Release notes unavailable',username:'maybe-finance',avatar:avatarUrl,publishedAt:day,body:null}
}
