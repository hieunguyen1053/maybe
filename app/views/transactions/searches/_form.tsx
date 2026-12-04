import type { Account, Category, Merchant, Tag } from '../../../models/ledger'
import { Buttonish, Icon, safeIconName, type IconName } from '../../../components/DS/buttonish'
import { Menu } from '../../../components/DS/menu'
import { AccountLogo } from '../../accounts/_logo'
import { transactionPageParams, type TransactionPage } from '../../../models/transaction/search_params'
import { workerColorLabelStyle } from '../../shared/color_contrast'

const options = [
  { key: 'account', label: 'Account', icon: 'layers' }, { key: 'date', label: 'Date', icon: 'calendar' },
  { key: 'type', label: 'Type', icon: 'tag' }, { key: 'amount', label: 'Amount', icon: 'hash' },
  { key: 'category', label: 'Category', icon: 'shapes' }, { key: 'tag', label: 'Tag', icon: 'tags' },
  { key: 'merchant', label: 'Merchant', icon: 'store' },
] satisfies { key: string; label: string; icon: IconName }[]

export type TransactionFilterChoices = { accounts: Account[]; categories: Category[]; tags: Tag[]; merchants: Merchant[] }
const list = (input: string | string[] | undefined) => Array.isArray(input) ? input : input ? [input] : []
type FilterChoice = {name:string;value?:string;color?:string|null;icon?:string}

export function TransactionFilters({ state, choices, perPage }: { state: TransactionPage; choices: TransactionFilterChoices; perPage: number }) {
  const values = state.q
  const active = 'bg-surface text-primary'
  const inactive = 'text-secondary hover:bg-container-inset'
  const inherited = transactionPageParams({ calendar: state.calendar, per_page: String(perPage),
    q: Object.fromEntries(Object.entries(values).filter(([key]) => key === 'account_ids' || key === 'active_accounts_only')) })
  const clear = transactionPageParams({ q: {}, calendar: state.calendar, per_page: state.calendar ? String(perPage) : undefined })
  clear.set('clear_filters', 'true')
  function checks(key:string,records:FilterChoice[],placeholder?:string) {
    const rows = records.map(({name,value=name,color,icon})=><label data-filter-name={name}
      class="filterable-item flex items-center gap-2 p-2 text-sm text-primary">
      <input type="checkbox" class="checkbox checkbox--light" name={`q[${key}][]`} value={value} checked={list(values[key]).includes(value)} />
      {icon && color ? <span class="worker-color-label inline-flex items-center gap-1 rounded-full px-2 py-1"
        style={`${workerColorLabelStyle(color)};background:color-mix(in oklab,${color} 10%,transparent)`}>
        <Icon name={safeIconName(icon)} size="sm" color="current" />{name}</span> :
        <>{color && <AccountLogo name={name} color={color} size="sm" />}{name}</>}
    </label>)
    if (!placeholder) return rows
    return <div data-controller="list-filter">
      <div class="relative">
        <span class="absolute inset-y-0 left-2 flex items-center"><Icon name="search" /></span>
        <input type="search" autocomplete="off" aria-label={placeholder} placeholder={placeholder}
          data-list-filter-target="input" data-action="input->list-filter#filter" class="w-full rounded-md border border-secondary bg-container px-2 py-2 pl-9 text-sm" />
      </div>
      <div class="my-2" data-list-filter-target="list">{rows}</div>
    </div>
  }
  function filter(key: string) {
    if (key === 'account') return checks('accounts',choices.accounts,'Filter accounts')
    if (key === 'category') return checks('categories',[
      {name:'Uncategorized',color:'#737373',icon:'circle-dashed'},
      ...choices.categories.toSorted((left,right)=>left.name<right.name?-1:left.name>right.name?1:0),
    ],'Filter category')
    if (key === 'merchant') return checks('merchants',choices.merchants,'Filter merchants')
    if (key === 'tag') return checks('tags',choices.tags,'Filter tags')
    if (key === 'type') return checks('types', [{ name: 'Income', value: 'income' }, { name: 'Expense', value: 'expense' }, { name: 'Transfer', value: 'transfer' }])
    if (key === 'date') return <div class="p-3">
      <input id="q_start_date" type="date" name="q[start_date]" placeholder="Start date" value={list(values.start_date)[0]}
        class="block w-full border border-secondary rounded-md bg-container py-2 pl-3 pr-3 focus:ring-gray-500 sm:text-sm" />
      <input id="q_end_date" type="date" name="q[end_date]" placeholder="End date" value={list(values.end_date)[0]}
        class="block w-full border border-secondary rounded-md bg-container py-2 pl-3 pr-3 focus:ring-gray-500 sm:text-sm mt-2" />
    </div>
    return <div class="space-y-3">
      <select class="form-field__input" name="q[amount_operator]" aria-label="Amount operator">
        {[['equal', 'Equal to'], ['greater', 'Greater than'], ['less', 'Less than']].map(([value, name]) =>
          <option value={value} selected={values.amount_operator === value}>{name}</option>)}
      </select>
      <input id="q_amount" class="form-field__input" name="q[amount]" aria-label="Amount" type="number" step="0.01" placeholder="0" inputmode="decimal" value={list(values.amount)[0]} />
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
        <Menu items={[]} variant="button" buttonId="transaction-filters-button" buttonText="Filter" buttonIcon="list-filter"
          buttonClass="inline-flex items-center gap-1 rounded-lg border border-secondary px-3 py-2 text-sm font-medium" offset={6}>
            <div data-controller="DS--tabs" data-DS--tabs-nav-btn-active-class={active} data-DS--tabs-nav-btn-inactive-class={inactive}>
              <div id="transaction-filters-menu" class="flex flex-col md:flex-row h-[50vh] z-10 md:h-80 w-[min(540px,calc(100vw_-_1rem))] overflow-hidden">
                <nav class="shrink-0 flex w-full md:w-44 flex-row md:flex-col items-start p-3 text-sm font-medium text-secondary border-b md:border-b-0 md:border-r border-secondary overflow-x-auto md:overflow-x-visible">
                  {options.map(({ key, label, icon }, index) => <button type="button" data-id={key} data-action="DS--tabs#show" data-DS--tabs-target="navBtn"
                    class={`w-full px-3 py-2 flex gap-2 items-center rounded-md ${index === 0 ? active : inactive}`}><Icon name={icon} /><span>{label}</span></button>)}
                </nav>
                <div class="flex flex-col grow overflow-y-auto"><div class="grow p-3 border-b border-secondary overflow-y-auto">
                  {options.map(({ key }, index) => <div data-id={key} class={index ? 'hidden' : ''} data-DS--tabs-target="panel">{filter(key)}</div>)}</div>
                  <div class="flex justify-between items-center gap-2 bg-container p-3 shrink-0">
                    <div>{Object.keys(values).length>0 && <Buttonish href={`/transactions?${clear}`} variant="ghost">Clear filters</Buttonish>}</div>
                    <div class="flex gap-2"><Buttonish variant="ghost" action="DS--menu#close">Cancel</Buttonish><Buttonish type="submit">Apply</Buttonish></div>
                  </div>
                </div>
              </div>
            </div>
        </Menu>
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

