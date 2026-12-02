import { Buttonish } from '../../components/DS/buttonish'
import { Menu, type MenuItem } from '../../components/DS/menu'
import type { ImportRow } from '../../jobs/application_job'
import { importEditable } from '../../models/import/lifecycle'
import { resourceDeletionConfirm } from '../layouts/application'

export type ImportHistoryRow = ImportRow & { account_name: string | null }

export const importNames = { transactions:'Transaction import', trades:'Trade import', accounts:'Account import', mint:'Mint import' } as const
const statuses = {
  draft:{label:'In progress',style:'bg-container-inset text-secondary'},
  processing:{label:'Processing rows',style:'bg-orange-500/5 text-orange-500 animate-pulse'},
  complete:{label:'Complete',style:'bg-green-500/5 text-green-600'},
  reverting:{label:'Reverting',style:'bg-orange-500/5 text-orange-500 animate-pulse'},
  failed:{label:'Failed',style:'bg-red-500/5 text-destructive'},
  revert_failed:{label:'Revert failed',style:'bg-red-500/5 text-destructive'},
}

export function ImportHistory({ records, timeZone }: { records:ImportHistoryRow[]; timeZone:string }) {
  const format = new Intl.DateTimeFormat('en-US', {
    month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZone,
  })
  return <section class="mx-auto max-w-4xl space-y-4">
    <header class="flex items-center justify-between"><h1 class="text-xl font-medium text-primary">Imports</h1>
      {!!records.length && <Buttonish href="/imports/new" icon="plus" frame="modal">New import</Buttonish>}
    </header>
    <div class="rounded-xl bg-container shadow-border-xs p-4">
      {records.length ? <div class="rounded-xl bg-container-inset p-1">
        <h2 class="px-4 py-2 uppercase text-secondary text-xs">Imports · {records.length}</h2>
        <div class="rounded-lg bg-container border border-tertiary divide-y divide-tertiary">{records.map((record)=>{
          const path = `/imports/${record.id}`
          const status = record.status==='failed' && record.failure_kind==='revert' ? 'revert_failed' : record.status
          const timestamp = new Date(record.updated_at ?? record.created_at)
          const date = Number.isNaN(timestamp.valueOf()) ? record.created_at : format.format(timestamp)
          const menu: MenuItem[] = [{text:'View',href:path}]
          if (status==='complete' || status==='revert_failed') menu.push({text:'Revert',href:path+'/revert',method:'put',destructive:true,
            confirm:JSON.stringify({title:'Revert import?',body:'This removes the imported data. You can review and import the CSV again.',confirmText:'Revert',variant:'destructive'})})
          else if (importEditable(record)) menu.push({text:'Delete',href:path,method:'delete',icon:'trash-2',confirm:resourceDeletionConfirm('import',true)})
          return <div id={`import_${record.id}`} class="flex justify-between items-center gap-3 px-4 py-3">
            <div class="flex flex-wrap items-center gap-2 min-w-0">
              <a href={path} class="text-primary text-sm hover:underline">{[record.account_name,importNames[record.kind] ?? 'CSV import'].filter(Boolean).join(' ')}: {date}</a>
              <span class={`px-2 py-0.5 rounded-full text-xs ${statuses[status].style}`}>{statuses[status].label}</span>
            </div>
            <Menu label="Import actions" items={menu} />
          </div>
        })}</div>
      </div> : <div class="flex flex-col items-center gap-3 p-8 text-secondary text-sm">
        <p>No imports yet.</p><Buttonish href="/imports/new" icon="plus" frame="modal">New import</Buttonish>
      </div>}
    </div>
  </section>
}
