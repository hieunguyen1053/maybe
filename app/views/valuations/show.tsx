import { Dialog } from '../../components/DS/buttonish'
import type { Entry } from '../../models/ledger'
import { formatMoney } from '../../../lib/money'
import { displayLongDate } from '../layouts/application'
import { BalanceForm, type ValuationDraft } from './_balance_form'

export function ValuationDrawer({ entry, draft, today, error }: { entry: Entry; draft: ValuationDraft; today: string; error?: string }) {
  const path = `/valuations/${entry.id}`
  return <Dialog title={entry.name} subtitle={`${formatMoney(entry.amount, entry.currency)} · ${displayLongDate(entry.date)}`} variant="drawer">
    <div class="space-y-4">
      <details class="rounded-xl border border-secondary bg-container p-4" open><summary class="cursor-pointer text-sm font-medium">Overview</summary>
        <div class="mt-4"><BalanceForm accountId={entry.account_id} currency={entry.currency} entryId={entry.id} draft={draft} today={today} error={error} /></div>
      </details>
      <details class="rounded-xl border border-secondary bg-container p-4"><summary class="cursor-pointer text-sm font-medium">Details</summary>
        <form method="post" action={path} data-controller="auto-submit-form" data-auto-submit-form-trigger-event-value="blur" class="mt-4">
          <input type="hidden" name="_method" value="patch" />
          <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span><textarea name="entry[notes]" rows={5}
            placeholder="Enter a note" data-auto-submit-form-target="auto">{draft.notes ?? entry.notes ?? ''}</textarea></label>
        </form>
      </details>
      <details class="rounded-xl border border-secondary bg-container p-4"><summary class="cursor-pointer text-sm font-medium">Settings</summary>
        <div class="mt-4 flex items-center justify-between gap-3"><div class="text-sm">
          <p class="font-medium">Delete value update</p><p class="text-secondary">This cannot be undone.</p></div>
          <form method="post" action={path} data-turbo-frame="_top"
            data-turbo-confirm={JSON.stringify({title:'Delete value update?',body:'This cannot be undone.',confirmText:'Delete',variant:'destructive'})}>
            <input type="hidden" name="_method" value="delete" /><button type="submit" class="button-secondary text-destructive">Delete</button>
          </form>
        </div>
      </details>
    </div>
  </Dialog>
}
