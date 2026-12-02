import type { queryEntries } from '../../models/ledger'
import { Buttonish, Icon, TurboFrame } from '../../components/DS/buttonish'
import { formatMoney } from '../../../lib/money'
import { TransactionDayGroup, TransactionTableHeader } from './_table'
import { entriesByDate } from '../../helpers/entries_helper'
import { transactionPageParams, type TransactionPage } from '../../models/transaction/search_params'
import type { transactionCalendar } from '../../models/transaction/calendar'
import { pageParams } from '../../models/application_record'
import { Pagination } from '../shared/_pagination'
import { bulkEditFrame } from './bulk_updates/new'
import { TransactionsCalendar } from './_calendar'
import { TransactionFilters, type TransactionFilterChoices } from './searches/_form'

type Results = Awaited<ReturnType<typeof queryEntries>>
export function TransactionsIndex({ results, choices, state, calendar, locale }: {
  results: Results; choices: TransactionFilterChoices; state: TransactionPage; calendar?: ReturnType<typeof transactionCalendar>; locale?:string
}) {
  const { entries: items, totals, dailyTotals, pagination, summaryCount } = results
  const byDate = calendar ? [] : entriesByDate(items)
  const perPage = calendar ? pageParams({ per_page: state.per_page ?? '' }, 20).perPage : pagination.per_page
  const listUrl = transactionPageParams({ q: state.q, per_page: String(perPage), page: calendar ? undefined : state.page })
  const calendarUrl = transactionPageParams({ q: state.q, per_page: String(perPage), calendar: state.calendar ?? {},
    page: calendar ? state.page : undefined })
  const menu = [['/rules/new?resource_type=transaction', 'New rule'], ['/rules', 'Edit rules'], ['/categories', 'Edit categories'],
    ['/tags', 'Edit tags'], ['/family_merchants', 'Edit merchants'], ['/imports', 'Edit imports']]
  return <div class={`space-y-4 flex flex-col ${calendar ? 'md:pb-20' : 'pb-20'}`} data-ledger-updates-content={calendar?undefined:'true'}>
    <header class="flex justify-between items-center text-primary font-medium"><h1 class="text-xl">Transactions</h1>
      <div class="flex items-center gap-5"><div class="flex items-center gap-2">
        <details class="relative"><summary class="cursor-pointer list-none" aria-label="Transaction menu"><Icon name="ellipsis" /></summary>
          <div class="absolute z-20 right-0 w-48 p-1 bg-container shadow-border-xs rounded-lg">{menu.map(([url, name]) =>
            <a class="block px-3 py-2 rounded-lg text-sm hover:bg-surface-hover" href={url}>{name}</a>)}</div>
        </details>
        <Buttonish href="/imports/new" icon="download" variant="outline" frame="modal" classes="hidden md:inline-flex">Import</Buttonish>
        <Buttonish href="/transactions/new" icon="plus" frame="modal" classes="hidden md:inline-flex">New transaction</Buttonish>
        <Buttonish href="/transactions/new" icon="plus" frame="modal" variant="icon_inverse" classes="rounded-full md:hidden" label="New transaction" />
      </div></div>
    </header>
    <nav class="flex w-fit items-center gap-1 rounded-lg bg-container-inset p-1" aria-label="Transactions view">
      {([['List', listUrl, !calendar], ['Calendar', calendarUrl, Boolean(calendar)]] as const).map(([label, url, selected]) =>
        <a href={`/transactions?${url}`} aria-current={selected ? 'page' : undefined}
          class={`rounded-md px-3 py-1.5 text-sm font-medium ${selected ? 'bg-container text-primary shadow-border-xs' : 'text-secondary hover:text-primary'}`}>{label}</a>)}
    </nav>
    {!calendar && <div class="grid grid-cols-1 md:grid-cols-3 bg-container rounded-xl shadow-border-xs md:divide-x divide-y md:divide-y-0 divide-alpha-black-100 theme-dark:divide-alpha-white-200">
      {([['total-transactions', 'Total transactions', summaryCount], ['total-income', 'Income', formatMoney(totals.income, totals.currency)],
        ['total-expense', 'Expenses', formatMoney(totals.expenses, totals.currency)]] as const).map(([id, label, value]) =>
        <div class="p-4 space-y-2"><p class="text-sm text-secondary">{label}</p><p class="text-primary font-medium text-xl" id={id}>{value}</p></div>)}
    </div>}
    <div id="transactions" data-controller={calendar ? undefined : 'bulk-select'} data-bulk-select-singular-label-value="transaction"
      data-bulk-select-plural-label-value="transactions" class="flex flex-col bg-container rounded-xl shadow-border-xs p-4">
      <TransactionFilters choices={choices} state={state} perPage={perPage} />
      {calendar ? <TransactionsCalendar calendar={calendar} state={state} currency={totals.currency} dailyTotals={dailyTotals} locale={locale} /> : <>
      <div id="entry-selection-bar" data-bulk-select-target="selectionBar" class="flex justify-center hidden">
        <div class="fixed bottom-30 md:bottom-6 z-10 flex items-center justify-between rounded-xl bg-gray-900 px-4 text-sm text-white md:w-[420px] w-[90%] py-1.5">
          <div class="flex items-center gap-2"><input type="checkbox" class="checkbox checkbox--dark" data-action="bulk-select#deselectAll" aria-label="Clear selection" />
            <p data-bulk-select-target="selectionBarText"></p></div>
          <div class="flex items-center gap-1 text-white">
            <TurboFrame id={bulkEditFrame} />
            <a class="p-1.5 rounded-md hover:bg-inverse" href="/transactions/bulk_update/new" aria-label="Edit selected transactions" title="Edit" data-turbo-frame={bulkEditFrame}><Icon name="pencil" /></a>
            <form action="/transactions/bulk_deletion" method="post" data-turbo-confirm="Delete selected transactions?" data-turbo-frame="_top">
              <button type="button" class="p-1.5 rounded-md hover:bg-inverse" aria-label="Delete selected transactions" title="Delete"
                data-bulk-select-scope-param="bulk_delete" data-action="bulk-select#submitBulkRequest"><Icon name="trash-2" /></button>
            </form>
          </div>
        </div>
      </div>
      {items.length ? <div class="grow overflow-y-auto">
        <TransactionTableHeader />
        <div class="space-y-6">{byDate.map(([date, entries]) => <TransactionDayGroup date={date} entries={entries} locale={locale} />)}</div>
      </div> : <div class="flex flex-col items-center justify-center py-16 gap-2"><p class="text-sm font-medium">No entries found</p>
        <p class="text-sm text-secondary">Try changing your filters or adding a transaction.</p></div>}
      <div class="pt-4"><Pagination info={pagination} path="/transactions" params={transactionPageParams(state)} /></div>
      </>}
    </div>
  </div>
}
