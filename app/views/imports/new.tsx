import { Dialog, FilledIcon, Icon, type IconName } from '../../components/DS/buttonish'
import type { ImportRow } from '../../jobs/application_job'
import { importNames } from './index'

export const sources = [
  { id: 'TransactionImport', kind: 'transactions', label: 'Import transactions', icon: 'download' },
  { id: 'TradeImport', kind: 'trades', label: 'Import portfolio', icon: 'activity' },
  { id: 'AccountImport', kind: 'accounts', label: 'Import accounts', icon: 'wallet' },
  { id: 'MintImport', kind: 'mint', label: 'Import from Mint', icon: 'download' },
] as const satisfies { id: string; kind: string; label: string; icon: IconName }[]

export function NewImport({ type, accountId, pending, hasAccounts }: { type?: string; accountId?: string; pending:ImportRow|null; hasAccounts:boolean }) {
  const available = sources.filter((source)=>(source.kind==='accounts' || hasAccounts) &&
    (!type || source.id===type || (type==='TransactionImport' && source.id==='MintImport')))
  const resume = pending && (!type || sources.find((source)=>source.kind===pending.kind)?.id===type) &&
    (!accountId || pending.account_id===accountId) ? pending : null
  return <Dialog title="New import" subtitle="Import your data from a CSV file.">
    <div class="rounded-xl bg-container-inset p-1">
      <h3 class="uppercase text-secondary text-xs font-medium px-1.5 py-2.5">Sources</h3>
      <ul class="bg-container shadow-border-xs rounded-lg">
        {resume && <li class="border-b border-tertiary"><a href={`/imports/${resume.id}`} data-turbo="false"
          class="flex gap-3 px-3 py-2 items-center hover:bg-container-hover rounded-lg text-sm">
          <FilledIcon icon="refresh-cw" />Resume {importNames[resume.kind] ?? 'CSV import'}<span class="ml-auto"><Icon name="chevron-right" /></span>
        </a></li>}
        {available.map((source) =>
        <li class="border-b border-tertiary last:border-b-0"><form action="/imports" method="post" data-turbo-frame="_top">
          <input type="hidden" name="import[type]" value={source.id} />
          {accountId && <input type="hidden" name="import[account_id]" value={accountId} />}
          <button class="flex items-center gap-4 w-full text-left hover:bg-container-hover rounded-lg p-3" type="submit"><FilledIcon icon={source.icon} />{source.label}</button>
        </form></li>)}</ul>
    </div>
  </Dialog>
}
