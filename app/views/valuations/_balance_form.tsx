import { Buttonish } from '../../components/DS/buttonish'
import { date } from '../../models/application_record'
import { Field, MoneyField, Notice } from '../layouts/application'

export type ValuationDraft = { date: string; amount: string; notes?: string }

export function BalanceForm({ accountId, currency, entryId, draft, today, minimum, error }: {
  accountId: string; currency: string; entryId?: string; draft: ValuationDraft; today: string; minimum?: string; error?: string
}) {
  let dateType = 'date'
  if (error && draft.date) {
    try { date(draft.date) } catch { dateType = 'text' }
  }
  const label = entryId ? 'Account value on date' : 'Balance'
  const target = entryId ? `/valuations/${entryId}/confirm_update` : '/valuations/confirm_create'
  return <form method="post" action={target} data-turbo-frame="modal" class="grid gap-3">
    {!entryId && <input type="hidden" name="entry[account_id]" value={accountId} />}
    <Notice message={error} error />
    <Field name="entry[date]" label="Date" type={dateType} value={draft.date} min={minimum} max={today} required />
    {error ? <Field name="entry[amount]" label={label} value={draft.amount} inputMode="decimal" required />
      : <MoneyField name="entry[amount]" label={label} value={draft.amount} currency={currency} disableCurrency required />}
    <div class="flex justify-end"><Buttonish type="submit">{entryId ? 'Update value' : 'Continue'}</Buttonish></div>
  </form>
}
