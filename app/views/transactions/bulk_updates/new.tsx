import { Buttonish, Dialog } from '../../../components/DS/buttonish'
import type { Category, Merchant, Tag } from '../../../models/ledger'
import { Field, Select, itemOptions } from '../../layouts/application'

export const bulkEditFrame = 'bulk_transaction_edit_drawer'

export function BulkUpdateDrawer({ today, categories, merchants, tags }: {
  today: string; categories: Category[]; merchants: Merchant[]; tags: Tag[]
}) {
  const summary = 'cursor-pointer px-3 py-2 rounded-xl bg-surface text-sm font-medium'
  return <Dialog variant="drawer" frame={bulkEditFrame} title={<span data-bulk-select-target="bulkEditDrawerHeader">Edit transactions</span>}>
    <form action="/transactions/bulk_update" method="post" data-turbo-frame="_top" class="h-full flex flex-col justify-between gap-4">
      <div class="space-y-4">
        <details open><summary class={summary}>Overview</summary>
          <div class="pt-3 pb-6"><Field label="Date" name="bulk_update[date]" type="date" max={today} /></div>
        </details>
        <details open><summary class={summary}>Transactions</summary>
          <div class="space-y-2 pt-3">
            <Select label="Category" name="bulk_update[category_id]" options={itemOptions(categories)} placeholder="Select a category" />
            <Select label="Merchant" name="bulk_update[merchant_id]" options={itemOptions(merchants)} placeholder="Select a merchant" />
            <input type="hidden" name="bulk_update[tag_ids][]" value="" />
            <label class="grid gap-1.5"><span class="text-sm font-medium">Tags</span>
              <select class="form-field__input h-40" name="bulk_update[tag_ids][]" aria-describedby="bulk-update-tags-help" multiple>
                <option value="">None</option>{tags.map(({id,name}) => <option value={id}>{name}</option>)}
              </select>
              <span class="text-xs text-secondary" id="bulk-update-tags-help">Selected tags replace existing tags. Leave empty to remove them.</span>
            </label>
            <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span>
              <textarea class="form-field__input" name="bulk_update[notes]" rows={5} placeholder="Enter a note that will be applied to selected transactions" />
            </label>
          </div>
        </details>
      </div>
      <div class="flex justify-end gap-2">
        <Buttonish variant="ghost" action="DS--dialog#close">Cancel</Buttonish>
        <button type="button" class="button" data-bulk-select-scope-param="bulk_update" data-action="bulk-select#submitBulkRequest">Save</button>
      </div>
    </form>
  </Dialog>
}
