import type { Account, Category, Merchant, Tag, queryEntries } from '../../models/ledger'
import { Buttonish, Icon, TurboFrame, type IconName } from '../../components/DS/buttonish'
import { formatMoney, Money } from '../../../lib/money'

type Item = Awaited<ReturnType<typeof queryEntries>>['entries'][number]
type FilterState = Record<string, string | string[]>
const options = [
  { key: 'account', label: 'Account', icon: 'wallet' }, { key: 'date', label: 'Date', icon: 'calendar' },
  { key: 'type', label: 'Type', icon: 'arrow-up-down' }, { key: 'amount', label: 'Amount', icon: 'credit-card' },
  { key: 'category', label: 'Category', icon: 'shapes' }, { key: 'merchant', label: 'Merchant', icon: 'store' },
  { key: 'tag', label: 'Tag', icon: 'tags' },
] satisfies { key: string; label: string; icon: IconName }[]

type Choices = { accounts: Account[]; categories: Category[]; tags: Tag[]; merchants: Merchant[] }
const list = (input: string | string[] | undefined) => Array.isArray(input) ? input : input ? [input] : []

function Filters({ values, choices, perPage }: { values: FilterState; choices: Choices; perPage: number }) {
  const active = 'bg-surface text-primary'
  const inactive = 'text-secondary hover:bg-container-inset'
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
    const query = new URLSearchParams({ per_page: String(perPage), filter_cleared: '1' })
    for (const [key, value] of Object.entries(values)) {
      for (const item of list(value)) {
        if ((target === key && changed === item) || (target === 'amount' && key === 'amount_operator')) continue
        query.append(`q[${key}]${Array.isArray(value) ? '[]' : ''}`, item)
      }
    }
    return '/transactions?' + query.toString()
  }
  return <>
    <form action="/transactions" method="get" id="transactions-search" data-controller="auto-submit-form">
      <input type="hidden" name="per_page" value={perPage} />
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
                    <a class="text-sm" href="/transactions?clear_filters=true">Clear filters</a><Buttonish type="submit">Apply</Buttonish>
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
        <span>{item}</span><Buttonish href={clearLink(key, item)} icon="x" variant="icon" label={`Remove ${item} filter`} /></li>))}
    </ul>
  </>
}

export function TransactionsIndex({ items, choices, filters, pagination, totals, query }: {
  items: Item[]; choices: Choices; filters: FilterState; totals: { income: string; expenses: string };
  pagination: { page: number; per_page: number; total_pages: number; total_count: number }; query: string
}) {
  const byDate = new Map<string, Item[]>()
  for (const item of items) {
    const date = byDate.get(item.date)
    if (date) date.push(item)
    else byDate.set(item.date, [item])
  }
  const titleDate = (day: string) => new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(day + 'T00:00:00Z'))
  const pageUrl = (page: number) => {
    const parameters = new URLSearchParams(query)
    parameters.set('page', String(page))
    return '/transactions?' + parameters.toString()
  }
  const menu = [['/rules/new?resource_type=transaction', 'New rule'], ['/rules', 'Edit rules'], ['/categories', 'Edit categories'],
    ['/tags', 'Edit tags'], ['/family_merchants', 'Edit merchants'], ['/imports', 'Edit imports']]
  return <div class="space-y-4 pb-20 flex flex-col">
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
    <div class="grid grid-cols-1 md:grid-cols-3 bg-container rounded-xl shadow-border-xs md:divide-x divide-y md:divide-y-0 divide-alpha-black-100 theme-dark:divide-alpha-white-200">
      {([['total-transactions', 'Total transactions', pagination.total_count], ['total-income', 'Income', formatMoney(totals.income)],
        ['total-expense', 'Expenses', formatMoney(totals.expenses)]] as const).map(([id, label, value]) =>
        <div class="p-4 space-y-2"><p class="text-sm text-secondary">{label}</p><p class="text-primary font-medium text-xl" id={id}>{value}</p></div>)}
    </div>
    <div id="transactions" data-controller="bulk-select" data-bulk-select-singular-label-value="transaction"
      data-bulk-select-plural-label-value="transactions" class="flex flex-col bg-container rounded-xl shadow-border-xs p-4">
      <Filters choices={choices} values={filters} perPage={pagination.per_page} />
      <div id="entry-selection-bar" data-bulk-select-target="selectionBar" class="flex justify-center hidden">
        <div class="fixed bottom-30 md:bottom-6 z-10 flex items-center justify-between rounded-xl bg-gray-900 px-4 text-sm text-white md:w-[420px] w-[90%] py-1.5">
          <div class="flex items-center gap-2"><input type="checkbox" class="checkbox checkbox--dark" data-action="bulk-select#deselectAll" aria-label="Clear selection" />
            <p data-bulk-select-target="selectionBarText"></p></div>
          <div class="flex items-center gap-1 text-white">
            <TurboFrame id="bulk_transaction_edit_drawer" />
            <a class="px-2 py-1" href="/transactions/bulk_update/new" data-turbo-frame="bulk_transaction_edit_drawer">Edit</a>
            <form action="/transactions/bulk_deletion" method="post" data-turbo-confirm="Delete selected transactions?" data-turbo-frame="_top">
              <button type="button" class="px-2 py-1" data-bulk-select-scope-param="bulk_delete" data-action="bulk-select#submitBulkRequest">Delete</button>
            </form>
          </div>
        </div>
      </div>
      {items.length ? <div class="grow overflow-y-auto">
        <div class="grid-cols-12 bg-container-inset rounded-xl px-5 py-3 text-xs uppercase font-medium text-secondary items-center mb-4 hidden md:grid">
          <div class="pl-0.5 col-span-8 flex items-center gap-4"><input type="checkbox" class="checkbox checkbox--light" aria-label="Select all"
            data-action="bulk-select#togglePageSelection" /><p>transaction</p></div><p class="col-span-2">category</p><p class="col-span-2 justify-self-end">amount</p>
        </div>
        <div class="space-y-6">{[...byDate].map(([date, entries]) => <div data-bulk-select-target="group">
          <div class="flex items-center justify-between py-2 text-sm text-secondary"><span class="flex gap-2"><input type="checkbox"
            data-action="bulk-select#toggleGroupSelection" class="checkbox checkbox--light" aria-label={`Select ${titleDate(date)}`} />{titleDate(date)}</span>
            <span>{formatMoney(entries.reduce((sum, e) => sum.plus(e.amount), new Money(0)), entries[0].currency)}</span></div>
          <div class="rounded-xl bg-container shadow-border-xs divide-y divide-gray-100 theme-dark:divide-gray-700">{entries.map((entry) =>
            <TurboFrame id={`entry_${entry.id}`}><TurboFrame id={`transaction_${entry.id}`}><div class="grid grid-cols-12 px-4 py-3 items-center text-sm gap-2">
              <div class="col-span-7 md:col-span-8 flex items-center gap-3 min-w-0"><input type="checkbox" class="checkbox checkbox--light"
                aria-label={`Select ${entry.name}`} value={entry.id} data-bulk-select-target="row" data-action="bulk-select#toggleRowSelection" data-id={entry.id} disabled={Boolean(entry.transfer_id)} />
                <div class="min-w-0"><a href={entry.transfer_id ? '/transfers/' + entry.transfer_id : '/transactions/' + entry.id} data-turbo-frame="drawer"
                  class="block truncate font-medium hover:underline">{entry.name}</a><span class="text-xs text-secondary">{entry.account_name}</span></div></div>
              <div class="hidden md:block md:col-span-2 truncate text-secondary">{entry.category_name ?? (entry.transfer_id ? 'Transfer' : 'Uncategorized')}</div>
              <div class={`col-span-5 md:col-span-2 text-right whitespace-nowrap font-medium tabular-nums ${entry.amount.startsWith('-') ? 'text-green-600' : ''}`}>
                {entry.transfer_id ? '+/- ' + formatMoney(new Money(entry.amount).abs(), entry.currency) : formatMoney(new Money(entry.amount).neg(), entry.currency)}</div>
            </div></TurboFrame></TurboFrame>)}</div>
        </div>)}</div>
      </div> : <div class="flex flex-col items-center justify-center py-16 gap-2"><p class="text-sm font-medium">No entries found</p>
        <p class="text-sm text-secondary">Try changing your filters or adding a transaction.</p></div>}
      <div class="pt-4 flex items-center justify-end gap-2 text-sm">
        {pagination.page > 1 && <Buttonish href={pageUrl(pagination.page - 1)} variant="outline">Previous</Buttonish>}
        {pagination.total_pages > 1 && <span>{pagination.page} / {pagination.total_pages}</span>}
        {pagination.page < pagination.total_pages && <Buttonish href={pageUrl(pagination.page + 1)} variant="outline">Next</Buttonish>}
      </div>
    </div>
  </div>
}
