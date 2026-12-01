import { Dialog, FilledIcon, type IconName } from '../../components/DS/buttonish'

export const sources = [
  { id: 'TransactionImport', kind: 'transactions', label: 'Import transactions', icon: 'download' },
  { id: 'TradeImport', kind: 'trades', label: 'Import portfolio', icon: 'activity' },
  { id: 'AccountImport', kind: 'accounts', label: 'Import accounts', icon: 'wallet' },
  { id: 'MintImport', kind: 'mint', label: 'Import from Mint', icon: 'download' },
] as const satisfies { id: string; kind: string; label: string; icon: IconName }[]

export function NewImport({ type }: { type?: string }) {
  return <Dialog title="New import" subtitle="Import your data from a CSV file.">
    <div class="rounded-xl bg-container-inset p-1">
      <h3 class="uppercase text-secondary text-xs font-medium px-1.5 py-2.5">Sources</h3>
      <ul class="bg-container shadow-border-xs rounded-lg">{sources.filter((source) => !type || source.id === type).map((source) =>
        <li class="border-b border-tertiary last:border-b-0"><form action="/imports" method="post" data-turbo-frame="_top">
          <input type="hidden" name="import[type]" value={source.id} />
          <button class="flex items-center gap-4 w-full text-left hover:bg-container-hover rounded-lg p-3" type="submit"><FilledIcon icon={source.icon} />{source.label}</button>
        </form></li>)}</ul>
    </div>
  </Dialog>
}
