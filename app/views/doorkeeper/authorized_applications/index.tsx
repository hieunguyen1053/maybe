import { localTimestampFormatter } from '../../../helpers/date'

export type AuthorizedOAuthApplication = {id:string;name:string;created_at:number|null}

const formatTime = localTimestampFormatter('UTC')

export function AuthorizedApplicationsIndex({applications}:{applications:AuthorizedOAuthApplication[]}) {
  return <main class="space-y-3">
    <h1 class="text-xl font-medium text-primary">Your authorized applications</h1>
    <div class="overflow-x-auto rounded-lg bg-container shadow-border-xs">
      <table class="w-full text-sm text-left">
        <thead class="border-b border-secondary text-secondary">
          <tr><th class="px-3 py-2">Application</th><th class="px-3 py-2">Created At</th><th class="px-3 py-2"><span class="sr-only">Actions</span></th></tr>
        </thead>
        <tbody class="divide-y divide-tertiary">
          {applications.map((application)=>{
            const date = application.created_at===null?null:new Date(application.created_at*1000)
            return <tr>
              <td class="px-3 py-2">{application.name}</td>
              <td class="px-3 py-2 whitespace-nowrap">{date?<time datetime={date.toISOString()}>{formatTime(date,'%Y-%m-%d %H:%M:%S')}</time>:'Unknown date'}</td>
              <td class="px-3 py-2 text-right">
                <form method="post" action={`/oauth/authorized_applications/${encodeURIComponent(application.id)}`}
                  data-turbo-confirm="Are you sure you want to revoke this application's access?">
                  <input name="_method" type="hidden" value="delete" />
                  <button type="submit" class="link text-destructive">Revoke</button>
                </form>
              </td>
            </tr>
          })}
          {!applications.length&&<tr><td colspan={3} class="px-3 py-4 text-secondary">No authorized applications.</td></tr>}
        </tbody>
      </table>
    </div>
  </main>
}
