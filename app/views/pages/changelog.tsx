import { raw } from 'hono/html'
import { releaseNotesUrl, type ReleaseNotes } from '../../models/provider/github'

const dateFormat = new Intl.DateTimeFormat('en-US',{month:'long',day:'2-digit',year:'numeric',timeZone:'UTC'})

export function Changelog({notes,unavailable}:{notes:ReleaseNotes;unavailable:boolean}) {
  const publishedDate = notes.publishedAt ? dateFormat.format(new Date(notes.publishedAt)):'Date unavailable'
  return <>
    <h1 class="text-primary text-3xl md:text-xl font-medium">What's new</h1>
    <div class="bg-container shadow-border-xs rounded-xl p-4 grow overflow-y-auto">
      <div class="flex flex-col md:flex-row justify-between gap-4">
        <div class="w-full md:w-1/3"><div class="md:px-3 flex items-center gap-3">
          {notes.avatar ? <div class="fg-inverse shrink-0 w-9 h-9">
            <img src={notes.avatar} alt="" class="rounded-full w-full h-full object-cover" />
          </div> : <div class="bg-gray-300 text-gray-600 theme-dark:bg-gray-700 theme-dark:text-gray-200 shrink-0 w-9 h-9 rounded-full flex items-center justify-center text-sm font-medium">
            {notes.username.charAt(0).toUpperCase() || '?'}
          </div>}
          <div>
            <a class="text-primary font-medium text-sm" href={`https://github.com/${encodeURIComponent(notes.username)}`}>@{notes.username}</a>
            <div class="text-secondary text-sm">{publishedDate}</div>
          </div>
        </div></div>
        <div class="w-full md:w-2/3 text-secondary text-sm prose prose--github-release-notes">
          <h2 class="mb-5 text-xl text-primary">{notes.name}</h2>
          {notes.body ? raw(notes.body) : unavailable ? <p>Unable to fetch the latest release notes at this time. Please check back later or visit our{' '}
            <a href={releaseNotesUrl} target="_blank" rel="noopener noreferrer">GitHub releases page</a> directly.</p> : 'No release notes available'}
        </div>
      </div>
    </div>
  </>
}
