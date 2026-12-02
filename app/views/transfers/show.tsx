import { Dialog, Icon } from '../../components/DS/buttonish'
import { accountables } from '../../models/account/accountable'
import type { Account, Category, Entry } from '../../models/ledger'
import { formatMoney, Money } from '../../../lib/money'
import { AccountLogo } from '../accounts/_account_sidebar_tabs'
import { displayLongDate, itemOptions, Select } from '../layouts/application'

export type TransferLeg = Entry & { account_name: string; account_type: Account['type']; account_classification: Account['classification'] }

function TransferLegDetails({ entry, direction }: { entry: TransferLeg; direction: 'From' | 'To' }) {
  const color = accountables.find(({ type }) => type === entry.account_type)?.color ?? 'var(--color-gray)'
  const incoming = direction === 'To'
  const amount = new Money(entry.amount)
  return <div class="space-y-3">
    <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">{direction}</dt>
      <dd class="flex items-center gap-2 font-medium"><AccountLogo name={entry.account_name} color={color} size="sm" />
        <a href={`/accounts/${entry.account_id}`} data-turbo-frame="_top">{entry.account_name}</a></dd></dl>
    <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Date</dt>
      <dd class="font-medium">{displayLongDate(entry.date)}</dd></dl>
    <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Amount</dt>
      <dd class={incoming ? 'font-medium text-green-500' : 'font-medium text-red-500'}>
        {incoming ? '+' : ''}{formatMoney(amount.isZero() ? '0' : amount.negated(), entry.currency)}</dd></dl>
  </div>
}

export function TransferDrawer({ id, inflow, outflow, notes, categories }: {
  id: string; inflow: TransferLeg; outflow: TransferLeg; notes: string | null; categories: Category[]
}) {
  const action = `/transfers/${id}`
  const subtitle = `${inflow.account_classification === 'liability' ? 'Payment' : 'Transfer'} to ${inflow.account_name}`
  const title = <span class="flex items-center gap-4"><span class="space-x-1">
    <span class="text-2xl">{formatMoney(new Money(inflow.amount).abs(),inflow.currency)}</span>
    <span class="text-lg text-secondary">{inflow.currency}</span></span><Icon name="arrow-right-left" size="sm" /></span>
  const summaryClass = 'cursor-pointer px-3 py-2 rounded-xl bg-surface text-sm font-medium'
  return <Dialog title={title} subtitle={subtitle} variant="drawer">
    <div class="space-y-4">
      <details open><summary class={summaryClass}>Overview</summary>
        <section class="pb-4 px-3 pt-2 text-sm space-y-3 text-primary">
          <TransferLegDetails entry={outflow} direction="From" />
          <hr class="border-tertiary my-2" />
          <TransferLegDetails entry={inflow} direction="To" />
        </section>
      </details>
      <details><summary class={summaryClass}>Details</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="space-y-2 mt-3">
          <input type="hidden" name="_method" value="patch" />
          {inflow.account_type === 'loan' && <Select name="transfer[category_id]" label="Category" options={itemOptions(categories)}
            placeholder="Uncategorized" selected={outflow.category_id} data-auto-submit-form-target="auto" />}
          <div class="form-field"><label class="form-field__label" for="transfer_notes">Notes</label>
            <textarea class="form-field__input" id="transfer_notes" name="transfer[notes]" rows={5} placeholder="Add a note to this transfer"
              data-auto-submit-form-target="auto">{notes ?? ''}</textarea></div>
        </form>
      </details>
      <details><summary class={summaryClass}>Settings</summary>
        <div class="pb-4"><div class="flex items-center justify-between gap-2 p-3">
          <div class="text-sm space-y-1"><h4 class="text-primary">Remove transfer?</h4>
            <p class="text-secondary">Both transactions will remain in their accounts.</p></div>
          <form method="post" action={action} data-turbo-frame="_top"
            data-turbo-confirm={JSON.stringify({title:'Remove transfer?',body:'Both transactions will remain in their accounts.',confirmText:'Remove transfer',variant:'destructive'})}>
            <input type="hidden" name="_method" value="delete" />
            <button type="submit" class="rounded-lg px-3 py-2 whitespace-nowrap text-red-500 text-sm font-medium border border-secondary">Remove transfer</button>
          </form>
        </div></div>
      </details>
    </div>
  </Dialog>
}
