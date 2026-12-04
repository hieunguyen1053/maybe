import type { Actor } from '../../../config/worker_types'
import { Icon } from '../../components/DS/buttonish'
import { releaseNotesUrl } from '../../models/provider/github'

export function UserMenu({ user, path, sessionId }: { user: Actor; path: string; sessionId:string }) {
  return <details class="relative" data-testid="user-menu">
    <summary class="cursor-pointer rounded-full list-none w-9 h-9 shrink-0" aria-label="User menu">
      <img alt="" src={`/settings/avatar/${user.id}`} width="36" height="36" class="rounded-full object-cover h-full w-full" />
    </summary>
    <div class="absolute z-40 right-0 lg:left-full lg:right-auto lg:bottom-0 lg:ml-3 w-64 rounded-xl bg-container shadow-border-xs">
      <div class="px-4 py-3 flex items-center gap-3">
        <div class="w-9 h-9 shrink-0"><img alt="" src={`/settings/avatar/${user.id}`} width="36" height="36" class="rounded-full" /></div>
        <div class="overflow-hidden text-ellipsis text-sm"><p class="font-medium">{user.name}</p><p class="text-secondary">{user.email}</p></div>
      </div>
      <div class="px-4 py-3 border-t border-tertiary"><p class="text-sm"><span class="font-medium text-primary">Version:</span>{' '}
        <a href={`${releaseNotesUrl}/tag/v0.6.0`} target="_blank" rel="noopener noreferrer" class="hover:underline">v0.6.0</a></p></div>
      <div class="border-t border-tertiary p-1 space-y-1">
        <a href={'/settings/profile?return_to=' + encodeURIComponent(path)} class="px-3 py-2 flex gap-2 items-center rounded-lg hover:bg-container-hover text-sm"><Icon name="settings" />Settings</a>
        <a href="/changelog" class="px-3 py-2 flex gap-2 items-center rounded-lg hover:bg-container-hover text-sm"><Icon name="box" />Changelog</a>
        <a href="/feedback" class="px-3 py-2 flex gap-2 items-center rounded-lg hover:bg-container-hover text-sm"><Icon name="megaphone" />Feedback</a>
        <a href="https://link.maybe.co/discord" class="px-3 py-2 flex gap-2 items-center rounded-lg hover:bg-container-hover text-sm"><Icon name="message-square-more" />Contact</a>
        <form method="post" action={`/sessions/${sessionId}`}><input type="hidden" name="_method" value="delete" />
          <button class="px-3 py-2 flex gap-2 items-center rounded-lg hover:bg-container-hover w-full text-sm" type="submit"><Icon name="log-out" />Log out</button></form>
      </div>
    </div>
  </details>
}
