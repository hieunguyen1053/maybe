import { formatMoney } from '../../../lib/money'
import { Buttonish, Icon } from '../../components/DS/buttonish'
import { entriesByDate } from '../../helpers/entries_helper'
import { transactionCalendarDayId, type transactionCalendar } from '../../models/transaction/calendar'
import type { queryEntries } from '../../models/ledger'
import { transactionPageParams, type TransactionPage } from '../../models/transaction/search_params'
import { displayLongDate } from '../../helpers/languages_helper'
import { TransactionDayGroup, TransactionTableHeader } from './_table'

type Results = Awaited<ReturnType<typeof queryEntries>>
type Totals = Results['totals']
type Calendar = ReturnType<typeof transactionCalendar>

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayHash = '#' + transactionCalendarDayId
const dayTitleId = 'transaction-calendar-day-title'
const emptyTotals = (currency: string): Totals => ({ currency, income: '0', expenses: '0' })

function calendarUrl(state: TransactionPage, month: string, day: string, page?: string) {
  const params = transactionPageParams({ ...state, calendar: { month, day }, page })
  return '/transactions?' + params
}

function CalendarArrow({ href, label, icon }: { href?: string; label: string; icon: 'chevron-left' | 'chevron-right' }) {
  return href ? <Buttonish href={href} icon={icon} label={label} variant="icon" />
    : <span class="flex size-9 items-center justify-center opacity-50" aria-hidden="true"><Icon name={icon} /></span>
}

function Amounts({ totals, prominent = false,locale='en' }: { totals: Totals; prominent?: boolean;locale?:string }) {
  return <div class={prominent ? 'space-y-1 text-sm' : 'mt-1 space-y-0.5 text-[11px]'}>
    {([
      ['Income', totals.income, 'text-green-700 theme-dark:text-green-400'],
      ['Expenses', totals.expenses, 'text-red-700 theme-dark:text-red-400'],
    ] as const).map(([label, amount, color]) => {
      const value = formatMoney(amount, totals.currency,{locale})
      return <div class={prominent ? 'flex items-baseline justify-between gap-1' : undefined} title={prominent ? `${label} ${value}` : value}>
        <span class={prominent ? 'truncate text-secondary' : 'sr-only'}>{label}</span>
        <span class={`block font-medium tabular-nums ${prominent ? 'min-w-0 break-all text-right' : 'whitespace-nowrap'} ${
          amount === '0' ? 'text-secondary' : color}`}>{value}</span>
      </div>
    })}
  </div>
}

function calendarMinimumWidth(empty: Totals, dailyTotals: Results['dailyTotals'],locale='en') {
  const amounts = [empty, ...(dailyTotals?.values() ?? [])].flatMap(({ income, expenses, currency }) =>
    [formatMoney(income, currency,{locale}), formatMoney(expenses, currency,{locale})])
  const longest = Math.max(...amounts.map((amount) => [...amount].length))
  // Reserve room for fallback currency glyphs and the padding and borders of all seven cells.
  return `max(30rem, calc(${(longest + 2) * weekdays.length}ch + 6rem))`
}

export function TransactionsCalendar({ calendar, state, currency, dailyTotals, locale }: {
  calendar: Calendar; state: TransactionPage; currency: string; dailyTotals: Results['dailyTotals']; locale?:string
}) {
  const { month, day, today, weeks, previous, next } = calendar
  const monthName = monthFormat.format(new Date(`${calendar.start}T00:00:00Z`))
  const empty = emptyTotals(currency)

  return <section id="transaction-calendar" data-ledger-updates-content="true">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
      <h2 class="text-lg font-medium" id="transaction-calendar-month">{monthName}</h2>
      <nav class="flex items-center gap-1" aria-label="Calendar month">
        <CalendarArrow href={previous && calendarUrl(state, previous, previous + '-01')} icon="chevron-left" label="Previous month" />
        <Buttonish href={calendarUrl(state, today.slice(0, 7), today)} variant="outline">Today</Buttonish>
        <CalendarArrow href={next && calendarUrl(state, next, next + '-01')} icon="chevron-right" label="Next month" />
      </nav>
    </div>
    <div class="relative min-w-0 overflow-x-auto rounded-xl border border-secondary" tabindex={0} role="region" aria-label="Monthly calendar">
      <table class="w-full table-fixed border-separate border-spacing-0 font-mono text-[11px]" aria-labelledby="transaction-calendar-month"
        style={{ minWidth: calendarMinimumWidth(empty, dailyTotals,locale) }}>
        <thead class="bg-container-inset font-sans text-secondary">
          <tr>{weekdays.map((weekday) => <th scope="col" class="px-2 py-2 text-left text-xs">{weekday}</th>)}</tr>
        </thead>
        <tbody>{weeks.map((week) => <tr>{week.map((date) => {
          const selected = date === day
          return <td class="border-t border-secondary not-first:border-l align-top">
            {date ? <a href={calendarUrl(state, month, date) + dayHash} data-calendar-date={date} aria-current={selected ? 'true' : undefined}
              class={`block h-20 min-w-0 px-1.5 py-1.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-500 ${
                selected ? 'bg-blue-50 ring-2 ring-inset ring-blue-500 theme-dark:bg-blue-950/50' : 'hover:bg-surface-hover'}`}>
              <time datetime={date} class={`inline-flex size-5 items-center justify-center rounded-full font-sans text-xs font-medium ${
                date === today ? 'bg-blue-600 text-white' : 'text-primary'}`}>
                <span class="sr-only">{date === today && 'Today, '}{displayLongDate(date,locale)}</span>
                <span aria-hidden="true">{Number(date.slice(-2))}</span>
              </time>
              <Amounts totals={dailyTotals?.get(date) ?? empty} locale={locale} />
            </a> : <div class="h-20 bg-container-inset" />}
          </td>
        })}</tr>)}</tbody>
      </table>
    </div>
  </section>
}

export function TransactionCalendarDayPanel({ day, state, results, locale }: { day: string; state: TransactionPage; results: Results; locale?:string }) {
  const { entries: items, dailyTotals, totals, pagination } = results
  const entries = entriesByDate(items)[0]?.[1] ?? []
  const pageUrl = (page: number) => calendarUrl(state, day.slice(0, 7), day, String(page)) + dayHash

  return <aside id={transactionCalendarDayId} aria-labelledby={dayTitleId} data-ledger-updates-panel="true"
    class="@container/day-panel min-w-0 scroll-mt-3 px-3 pb-5 md:min-h-0 md:overflow-y-auto md:border-l md:border-secondary md:bg-container md:py-4">
    <TransactionDayGroup date={day} entries={entries} compact titleId={dayTitleId} locale={locale}>
      <div class="border-b border-secondary px-3 py-2"><Amounts totals={dailyTotals?.get(day) ?? emptyTotals(totals.currency)} prominent locale={locale} /></div>
      {entries.length ? <TransactionTableHeader compact />
        : <p class="p-3 text-sm text-secondary">No transactions for this day</p>}
    </TransactionDayGroup>
    {pagination.total_pages > 1 && <nav class="flex items-center justify-between p-2" aria-label="Daily transactions pagination">
      <CalendarArrow href={pagination.page > 1 ? pageUrl(pagination.page - 1) : undefined} icon="chevron-left" label="Previous transactions" />
      <span class="text-xs text-secondary">Page {pagination.page} of {pagination.total_pages}</span>
      <CalendarArrow href={pagination.page < pagination.total_pages ? pageUrl(pagination.page + 1) : undefined} icon="chevron-right" label="Next transactions" />
    </nav>}
  </aside>
}
