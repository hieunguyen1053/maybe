import type { Account, Category, Merchant, Tag, queryEntries } from '../../models/ledger'
import { Buttonish, Icon, TurboFrame, type IconName } from '../../components/DS/buttonish'
import { formatMoney } from '../../../lib/money'
import { TransactionDayGroup, TransactionTableHeader } from './_table'
import { entriesByDate } from '../../helpers/entries_helper'
import { transactionPageParams, type TransactionPage } from '../../models/transaction/search_params'
import type { transactionCalendar } from '../../models/transaction/calendar'
import { pageParams } from '../../models/application_record'
import { Pagination } from '../shared/_pagination'
import { bulkEditFrame } from './bulk_updates/new'
import { TransactionsCalendar } from './_calendar'

type Results = Awaited<ReturnType<typeof queryEntries>>
const options = [
  { key: 'account', label: 'Account', icon: 'wallet' }, { key: 'date', label: 'Date', icon: 'calendar' },
  { key: 'type', label: 'Type', icon: 'arrow-up-down' }, { key: 'amount', label: 'Amount', icon: 'credit-card' },
  { key: 'category', label: 'Category', icon: 'shapes' }, { key: 'merchant', label: 'Merchant', icon: 'store' },
  { key: 'tag', label: 'Tag', icon: 'tags' },
] satisfies { key: string; label: string; icon: IconName }[]

type Choices = { accounts: Account[]; categories: Category[]; tags: Tag[]; merchants: Merchant[] }
const list = (input: string | string[] | undefined) => Array.isArray(input) ? input : input ? [input] : []

function Filters({ state, choices, perPage }: { state: TransactionPage; choices: Choices; perPage: number }) {
  const values = state.q
  const active = 'bg-surface text-primary'
  const inactive = 'text-secondary hover:bg-container-inset'
  const inherited = transactionPageParams({ calendar: state.calendar, per_page: String(perPage),
    q: Object.fromEntries(Object.entries(values).filter(([key]) => key === 'account_ids' || key === 'active_accounts_only')) })
  const clear = transactionPageParams({ q: {}, calendar: state.calendar, per_page: state.calendar ? String(perPage) : undefined })
  clear.set('clear_filters', 'true')
  function checks(key: string, records: { name: string; value: string }[]) {
    return records.map(({ name, value }) => <label class="flex items-center gap-2 py-1 text-sm">
      <input type="checkbox" class="checkbox" name={`q[${key}][]`} value={value} checked={list(values[key]).includes(value)} />{name}
    </label>)
  }
  function filter(key: string) {
    if (key === 'account') return checks('accounts', choices.accounts.map(({ name }) => ({ name, value: name })))
    if (key === 'category') return checks('categories', ['Uncategorized', ...choices.categories.map((c) => c.name)].map((name) => ({ name, value: name })))
    if (key === 'merchant') return checks('merchants', choices.merchants.map(({ name }) => ({ name, value: name })))
    if (key === 'tag') return checks('tags', choices.tags.map(({ name }) => ({ name, value: name })))
    if (key === 'type') return checks('types', [{ name: 'Income', value: 'income' }, { name: 'Expense', value: 'expense' }, { name: 'Transfer', value: 'transfer' }])
    if (key === 'date') return <div class="flex flex-col gap-3">
      <label class="text-sm" for="q_start_date">Start date</label><input class="form-field__input" id="q_start_date" type="date" name="q[start_date]" value={list(values.start_date)[0]} />
      <label class="text-sm" for="q_end_date">End date</label><input class="form-field__input" id="q_end_date" type="date" name="q[end_date]" value={list(values.end_date)[0]} />
    </div>
    return <div class="space-y-3">
      <select class="form-field__input" name="q[amount_operator]" aria-label="Amount operator">
        {[['equal', 'Equal to'], ['greater', 'Greater than'], ['less', 'Less than']].map(([value, name]) =>
          <option value={value} selected={values.amount_operator === value}>{name}</option>)}
      </select>
      <input id="q_amount" class="form-field__input" name="q[amount]" aria-label="Amount" placeholder="0" inputmode="decimal" value={list(values.amount)[0]} />
    </div>
  }
  function clearLink(target: string, changed: string) {
    const query = transactionPageParams(state)
    query.set('param_key', target)
    query.set('param_value', changed)
    return `/transactions/clear_filter?${query}`
  }
  return <>
    <form action="/transactions" method="get" id="transactions-search" data-controller="auto-submit-form">
      {[...inherited].map(([name, value]) => <input type="hidden" name={name} value={value} />)}
      <div class="flex gap-2 mb-4">
        <div class="grow"><div class="flex items-center px-3 py-2 gap-2 border border-secondary rounded-lg focus-within:ring-secondary focus-within:border-secondary">
          <Icon name="search" /><input name="q[search]" id="q_search" placeholder="Search transactions ..."
            value={list(values.search)[0]} class="form-field__input placeholder:text-sm placeholder:text-secondary" data-auto-submit-form-target="auto" />
        </div></div>
        <details class="relative">
          <summary id="transaction-filters-button" class="list-none cursor-pointer inline-flex items-center gap-1 rounded-lg border border-secondary px-3 py-2 text-sm font-medium"><Icon name="list-filter" />Filter</summary>
          <div class="absolute z-20 right-0 mt-2 bg-container rounded-xl shadow-border-xs">
            <div data-controller="DS--tabs" data-DS--tabs-nav-btn-active-class={active} data-DS--tabs-nav-btn-inactive-class={inactive}>
              <div id="transaction-filters-menu" class="flex flex-col md:flex-row h-[50vh] z-10 md:h-80 w-full md:w-[540px] top-12 right-0 overflow-hidden">
                <nav class="shrink-0 flex w-full md:w-44 flex-row md:flex-col items-start p-3 text-sm font-medium text-secondary border-b md:border-b-0 md:border-r border-secondary overflow-x-auto md:overflow-x-visible">
                  {options.map(({ key, label, icon }, index) => <button type="button" data-id={key} data-action="DS--tabs#show" data-DS--tabs-target="navBtn"
                    class={`w-full px-3 py-2 flex gap-2 items-center rounded-md ${index === 0 ? active : inactive}`}><Icon name={icon} /><span>{label}</span></button>)}
                </nav>
                <div class="flex flex-col grow overflow-y-auto"><div class="grow p-3 border-b border-secondary overflow-y-auto">
                  {options.map(({ key }, index) => <div data-id={key} class={index ? 'hidden' : ''} data-DS--tabs-target="panel">{filter(key)}</div>)}</div>
                  <div class="flex justify-between items-center gap-2 bg-container p-3 shrink-0">
                    <a class="text-sm" href={`/transactions?${clear}`}>Clear filters</a><Buttonish type="submit">Apply</Buttonish>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </details>
      </div>
    </form>
    <ul id="transaction-search-filters" class="flex items-center flex-wrap gap-2 mb-4">
      {Object.entries(values).filter(([key]) => key !== 'amount_operator').flatMap(([key, value]) => list(value).map((item) => <li class="rounded-lg bg-container-inset px-2 py-1 text-xs flex items-center gap-2">
        <span>{item}</span><form method="post" action={clearLink(key, item)} data-turbo-frame="_top">
          <input type="hidden" name="_method" value="delete" />
          <button type="submit" class="inline-flex cursor-pointer items-center" aria-label={`Remove ${item} filter`}><Icon name="x" size="sm" /></button>
        </form></li>))}
    </ul>
  </>
}

export function TransactionsIndex({ results, choices, state, calendar }: {
  results: Results; choices: Choices; state: TransactionPage; calendar?: ReturnType<typeof transactionCalendar>
}) {
  const { entries: items, totals, dailyTotals, pagination } = results
  const byDate = calendar ? [] : entriesByDate(items)
  const perPage = calendar ? pageParams({ per_page: state.per_page ?? '' }, 20).perPage : pagination.per_page
  const listUrl = transactionPageParams({ q: state.q, per_page: String(perPage), page: calendar ? undefined : state.page })
  const calendarUrl = transactionPageParams({ q: state.q, per_page: String(perPage), calendar: state.calendar ?? {},
    page: calendar ? state.page : undefined })
  const menu = [['/rules/new?resource_type=transaction', 'New rule'], ['/rules', 'Edit rules'], ['/categories', 'Edit categories'],
    ['/tags', 'Edit tags'], ['/family_merchants', 'Edit merchants'], ['/imports', 'Edit imports']]
  return <div class={`space-y-4 flex flex-col ${calendar ? 'md:pb-20' : 'pb-20'}`}>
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
      {([['total-transactions', 'Total transactions', pagination.total_count], ['total-income', 'Income', formatMoney(totals.income, totals.currency)],
        ['total-expense', 'Expenses', formatMoney(totals.expenses, totals.currency)]] as const).map(([id, label, value]) =>
        <div class="p-4 space-y-2"><p class="text-sm text-secondary">{label}</p><p class="text-primary font-medium text-xl" id={id}>{value}</p></div>)}
    </div>}
    <div id="transactions" data-controller={calendar ? undefined : 'bulk-select'} data-bulk-select-singular-label-value="transaction"
      data-bulk-select-plural-label-value="transactions" class="flex flex-col bg-container rounded-xl shadow-border-xs p-4">
      <Filters choices={choices} state={state} perPage={perPage} />
      {calendar ? <TransactionsCalendar calendar={calendar} state={state} currency={totals.currency} dailyTotals={dailyTotals} /> : <>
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
        <div class="space-y-6">{byDate.map(([date, entries]) => <TransactionDayGroup date={date} entries={entries} />)}</div>
      </div> : <div class="flex flex-col items-center justify-center py-16 gap-2"><p class="text-sm font-medium">No entries found</p>
        <p class="text-sm text-secondary">Try changing your filters or adding a transaction.</p></div>}
      <div class="pt-4"><Pagination info={pagination} path="/transactions" params={transactionPageParams(state)} /></div>
      </>}
    </div>
  </div>
}
