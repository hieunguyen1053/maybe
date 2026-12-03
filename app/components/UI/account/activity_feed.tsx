import { Icon, TurboFrame } from '../../DS/buttonish'
import { Menu } from '../../DS/menu'
import { Tooltip } from '../../DS/tooltip'
import { displayLongDate } from '../../../helpers/languages_helper'
import { Pagination } from '../../../views/shared/_pagination'
import { resourceDeletionConfirm } from '../../../views/layouts/application'
import type { Account, queryEntries } from '../../../models/ledger'
import type { AccountActivityBalance } from '../../../services/finance_compute'
import { formatMoney } from '../../../../lib/money'
import { BalanceReconciliation } from './balance_reconciliation'
import { ActivityEntry } from './activity_entry'

export function activityFrameId(accountId: string) { return `entries_account_${accountId}` }

export function ActivityFeed({ account, entries, pagination, params, search, balances, locale }: {
  account: Account; entries: Awaited<ReturnType<typeof queryEntries>>['entries'];
  pagination: Awaited<ReturnType<typeof queryEntries>>['pagination']; params: URLSearchParams; search:string; balances:Record<string,AccountActivityBalance|null>; locale?:string
}) {
  const path = `/accounts/${account.id}`
  const groups:{date:string;entries:typeof entries}[]=[]
  const byDate=new Map<string,typeof entries>()
  for(const entry of entries) {
    let group=byDate.get(entry.date)
    if(!group) { group=[];byDate.set(entry.date,group);groups.push({date:entry.date,entries:group}) }
    group.push(entry)
  }
  return <TurboFrame id={activityFrameId(account.id)}><div class="bg-container p-5 shadow-border-xs rounded-xl" data-controller="bulk-select"
    data-bulk-select-singular-label-value="entry" data-bulk-select-plural-label-value="entries">
    <div class="mb-4 flex items-center justify-between" data-testid="activity-menu"><h2 class="text-lg font-medium">Activity</h2>
      <Menu variant="button" buttonText="New" buttonIcon="plus" items={[
        { text: 'New balance', href: `/valuations/new?account_id=${account.id}`, icon: 'circle-dollar-sign', frame: 'modal' },
        ...(account.type !== 'crypto' ? [{ text: 'New transaction', href: `${account.type === 'investment' ? '/trades/new' : '/transactions/new'}?account_id=${account.id}`,
          icon: 'credit-card' as const, frame: 'modal' }] : []),
      ]} />
    </div>
    <form action={path} id="entries-search" method="get" data-controller="auto-submit-form" data-turbo-action="replace" class="mb-4 flex gap-2">
      <input type="hidden" name="account_id" value={account.id} />
      {[...params].filter(([key]) => ['period', 'chart_view', 'tab', 'per_page'].includes(key))
        .map(([key, value]) => <input type="hidden" name={key} value={value} />)}
      <div class="grow"><div class="flex items-center gap-2 rounded-lg border border-secondary px-3 py-2 focus-within:border-gray-900 focus-within:ring-gray-100">
        <Icon name="search" />
        <input type="search" name="q[search]" aria-label="Search entries by name" placeholder="Search entries by name" value={search}
          class="form-field__input placeholder:text-sm placeholder:text-secondary" data-auto-submit-form-target="auto" />
      </div></div>
    </form>
    {groups.length ? <>
      <div class="grid bg-container-inset rounded-xl grid-cols-12 items-center uppercase text-xs font-medium text-secondary px-5 py-3 mb-4">
        <div class="pl-0.5 col-span-8 flex items-center gap-4"><input type="checkbox" class="checkbox checkbox--light" aria-label="Select all entries"
          data-bulk-select-target="page" data-action="bulk-select#togglePageSelection" /><span>Date</span></div>
        <p class="col-span-4 justify-self-end">Amount</p>
      </div>
      <div class="space-y-4">{groups.map((group)=>{
        const balance=balances[group.date]??null
        return <div id={`entries_${group.date}_account_${account.id}`} class="bg-container-inset rounded-xl p-1 w-full" data-bulk-select-target="group">
          <details class="group">
            <summary class="cursor-pointer">
              <div class="flex items-center justify-between px-4 py-2 text-xs font-medium text-secondary">
                <div class="flex items-center gap-4 pl-0.5">
                  <input type="checkbox" id={`selection_entry_${group.date}`} aria-label={`Select ${displayLongDate(group.date,locale)}`}
                    class="checkbox checkbox--light" data-action="bulk-select#toggleGroupSelection" />
                  <p class="space-x-1.5 uppercase">{displayLongDate(group.date,locale)} <span>·</span> {group.entries.length}</p>
                </div>
                <div class="flex items-center gap-4">
                  <span class="flex items-center gap-2 font-medium text-primary">{formatMoney(balance?.end_balance??'0',account.currency)}
                    <Tooltip text="The end of day balance, after all transactions and adjustments" placement="left" /></span>
                  <span class="transition-transform group-open:rotate-180"><Icon name="chevron-down" /></span>
                </div>
              </div>
            </summary>
            <div class="p-4"><BalanceReconciliation account={account} balance={balance} /></div>
          </details>
          <div class="rounded-lg bg-container shadow-border-xs">{group.entries.map((entry) => <ActivityEntry entry={entry} />)}</div>
        </div>
      })}</div>
      <div class="p-4"><Pagination info={pagination} path={path} params={params} /></div>
    </> : <p class="text-secondary text-sm p-4">No entries yet</p>}
    <div class="fixed bottom-6 z-20 flex w-[90%] items-center justify-between rounded-xl bg-gray-900 px-4 py-1.5 text-sm text-white md:w-[420px] hidden"
      data-bulk-select-target="selectionBar">
      <div class="flex items-center gap-2"><input type="checkbox" checked class="checkbox checkbox--dark" data-action="bulk-select#deselectAll" />
        <p data-bulk-select-target="selectionBarText"></p></div>
      <form method="post" action="/transactions/bulk_deletion" data-turbo-confirm={resourceDeletionConfirm('entry')} data-turbo-frame="_top">
        <button type="button" data-bulk-select-scope-param="bulk_delete" data-action="bulk-select#submitBulkRequest"
          class="p-1.5 text-secondary hover:bg-inverse rounded-md" title="Delete selected entries"><Icon name="trash-2" /></button>
      </form>
    </div>
  </div></TurboFrame>
}

