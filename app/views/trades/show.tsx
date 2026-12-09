import { Dialog } from '../../components/DS/buttonish'
import type { Entry } from '../../models/ledger'
import type { SecurityPrice } from '../../models/security'
import { Field, MoneyField, Notice, Select } from '../layouts/application'
import { TradeHeader } from './_header'

export type TradeEdit = { date?: string; nature?: string; quantity?: string; price?: string; notes?: string; excluded?: string }

export function TradeDrawer({ entry, ticker, marketPrice, today, draft = {}, error, locale }: {
  entry: Entry; ticker: string; marketPrice: SecurityPrice | null; today: string; draft?: TradeEdit; error?: string; locale?:string
}) {
  const action = `/trades/${entry.id}`
  const summaryClass = 'cursor-pointer px-3 py-2 bg-surface rounded-xl text-sm font-medium'
  const price = draft.price ?? entry.price ?? ''
  return <Dialog title={entry.name} variant="drawer" header={<TradeHeader entry={entry} ticker={ticker} marketPrice={marketPrice} locale={locale} />}>
    <div class="space-y-4">
      <Notice message={error} error />
      <details open><summary class={summaryClass}>Details</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="space-y-2 pt-3 pb-4">
          <input type="hidden" name="_method" value="patch" />
          <input type="hidden" name="entry[entryable_attributes][id]" value={entry.trade_id ?? undefined} />
          <Field name="entry[date]" label="Date" type="date" value={draft.date ?? entry.date} max={today} data-auto-submit-form-target="auto" />
          <div class="grid grid-cols-[1fr_2fr] gap-2">
            <Select name="entry[nature]" label="Type" selected={draft.nature ?? (entry.amount.startsWith('-') ? 'inflow' : 'outflow')}
              options={[{ value:'outflow', label:'Buy' }, { value:'inflow', label:'Sell' }]} data-auto-submit-form-target="auto" />
            <Field name="entry[entryable_attributes][qty]" label="Quantity" type={error ? 'text' : 'number'} step="any" inputMode="decimal"
              value={draft.quantity ?? entry.quantity?.replace('-','')} data-auto-submit-form-target="auto" />
          </div>
          {error ? <Field name="entry[entryable_attributes][price]" label="Cost per Share" value={price} inputMode="decimal" data-auto-submit-form-target="auto" />
            : <MoneyField name="entry[entryable_attributes][price]" label="Cost per Share" currency={entry.trade_currency ?? entry.currency}
              value={price} min={0} disableCurrency autoSubmit />}
        </form>
      </details>
      <details open={draft.notes !== undefined}><summary class={summaryClass}>Additional</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="space-y-2 pt-3 pb-4">
          <input type="hidden" name="_method" value="patch" />
          <label class="grid gap-1.5"><span class="text-sm font-medium">Note</span><textarea class="form-field__input" name="entry[notes]" rows={5}
            placeholder="Add any additional notes here..." data-auto-submit-form-target="auto">{draft.notes ?? entry.notes ?? ''}</textarea></label>
        </form>
      </details>
      <details open={draft.excluded !== undefined}><summary class={summaryClass}>Settings</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="p-3">
          <input type="hidden" name="_method" value="patch" /><input type="hidden" name="entry[excluded]" value="0" />
          <label class="flex cursor-pointer items-center justify-between gap-2"><span class="text-sm space-y-1 block"><span class="block">Exclude from analytics</span>
            <span class="text-secondary">This trade will not be included in reports and calculations</span></span>
            <input type="checkbox" name="entry[excluded]" value="1" checked={draft.excluded === undefined ? Boolean(entry.excluded) : draft.excluded === '1'}
              data-auto-submit-form-target="auto" />
          </label>
        </form>
        <div class="flex items-center justify-between gap-2 p-3"><div class="text-sm space-y-1"><h4>Delete Trade</h4>
          <p class="text-secondary">This action cannot be undone</p></div>
          <form method="post" action={action} data-turbo-frame="_top" data-turbo-confirm={JSON.stringify({ title:'Delete Trade?',body:'This action cannot be undone',confirmText:'Delete',variant:'destructive' })}>
            <input type="hidden" name="_method" value="delete" />
            <button type="submit" class="rounded-lg px-3 py-2 text-red-500 theme-dark:text-red-400 text-sm font-medium border border-secondary">Delete</button>
          </form>
        </div>
      </details>
    </div>
  </Dialog>
}
