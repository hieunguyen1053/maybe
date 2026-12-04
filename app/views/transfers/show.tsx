import { Buttonish, Dialog, Icon } from '../../components/DS/buttonish'
import { accountables } from '../../models/account/accountable'
import type { Category } from '../../models/ledger'
import type { TransferLeg } from '../../models/transfer'
import { formatMoney, Money } from '../../../lib/money'
import { AccountLogo } from '../accounts/_logo'
import { itemOptions, Notice, Select } from '../layouts/application'
import { displayLongDate } from '../../helpers/languages_helper'

export const transferErrorId = (id:string)=>`transfer_error_${id}`

function TransferLegDetails({ entry, direction, locale }: { entry: TransferLeg; direction: 'From' | 'To'; locale?:string }) {
  const color = accountables.find(({ type }) => type === entry.account_type)?.color ?? 'var(--color-gray)'
  const incoming = direction === 'To'
  const amount = new Money(entry.amount)
  return <div class="space-y-3">
    <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">{direction}</dt>
      <dd class="flex items-center gap-2 font-medium"><AccountLogo name={entry.account_name} color={color} size="sm" />
        <a href={`/accounts/${entry.account_id}`} data-turbo-frame="_top">{entry.account_name}</a></dd></dl>
    <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Date</dt>
      <dd class="font-medium">{displayLongDate(entry.date,locale)}</dd></dl>
    <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Amount</dt>
      <dd class={incoming ? 'font-medium text-green-500 theme-dark:text-green-400' : 'font-medium text-red-500 theme-dark:text-red-400'}>
        {incoming ? '+' : ''}{formatMoney(amount.isZero() ? '0' : amount.negated(), entry.currency,{locale})}</dd></dl>
  </div>
}

export function TransferDrawer({ id, inflow, outflow, notes, categories, locale, error, draft }: {
  id: string; inflow: TransferLeg; outflow: TransferLeg; notes: string | null; categories: Category[]; locale?:string
  error?:string; draft?:{notes?:string;category?:string}
}) {
  const action = `/transfers/${id}`
  const subtitle = `${inflow.account_classification === 'liability' ? 'Payment' : 'Transfer'} to ${inflow.account_name}`
  const header = <div class="space-y-1">
    <div class="flex items-center gap-4"><h3 class="font-medium">
      <span class="text-2xl">{formatMoney(new Money(inflow.amount).abs(),inflow.currency,{locale})}</span>{' '}
      <span class="text-lg text-secondary">{inflow.currency}</span></h3><Icon name="arrow-right-left" size="sm" /></div>
    <span class="text-sm text-secondary">{subtitle}</span>
  </div>
  const summaryClass = 'cursor-pointer px-3 py-2 rounded-xl bg-surface text-sm font-medium'
  return <Dialog title={subtitle} header={header} variant="drawer">
    <div class="space-y-4">
      <div id={transferErrorId(id)} aria-live="polite"><Notice message={error} error /></div>
      <details open><summary class={summaryClass}>Overview</summary>
        <section class="pb-4 px-3 pt-2 text-sm space-y-3 text-primary">
          <TransferLegDetails entry={outflow} direction="From" locale={locale} />
          <hr class="border-tertiary my-2" />
          <TransferLegDetails entry={inflow} direction="To" locale={locale} />
          <div class="flex justify-end">
            <Buttonish href={`${action}/accounts/edit`} frame="modal" variant="outline">Change accounts</Buttonish>
          </div>
        </section>
      </details>
      <details open={error?true:undefined}><summary class={summaryClass}>Details</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="space-y-2 mt-3">
          <input type="hidden" name="_method" value="patch" />
          {inflow.account_type === 'loan' && <Select name="transfer[category_id]" label="Category" options={itemOptions(categories)}
            placeholder="Uncategorized" selected={draft?.category??outflow.category_id} data-auto-submit-form-target="auto" />}
          <div class="form-field"><label class="form-field__label" for="transfer_notes">Notes</label>
            <textarea class="form-field__input" id="transfer_notes" name="transfer[notes]" rows={5} placeholder="Add a note to this transfer"
              data-auto-submit-form-target="auto">{draft?.notes??notes??''}</textarea></div>
        </form>
      </details>
      <details><summary class={summaryClass}>Settings</summary>
        <div class="pb-4"><div class="flex items-center justify-between gap-2 p-3">
          <div class="text-sm space-y-1"><h4 class="text-primary">Remove transfer?</h4>
            <p class="text-secondary">Both transactions will remain in their accounts.</p></div>
          <form method="post" action={action} data-turbo-frame="_top"
            data-turbo-confirm={JSON.stringify({title:'Remove transfer?',body:'Both transactions will remain in their accounts.',confirmText:'Remove transfer',variant:'destructive'})}>
            <input type="hidden" name="_method" value="delete" />
            <button type="submit" class="rounded-lg px-3 py-2 whitespace-nowrap text-red-500 theme-dark:text-red-400 text-sm font-medium border border-secondary">Remove transfer</button>
          </form>
        </div></div>
      </details>
    </div>
  </Dialog>
}
