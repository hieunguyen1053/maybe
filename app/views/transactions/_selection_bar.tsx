import { Icon, TurboFrame } from '../../components/DS/buttonish'
import { bulkEditFrame } from './bulk_updates/new'

export function TransactionSelectionBar() {
  return <div id="entry-selection-bar" data-bulk-select-target="selectionBar" class="flex justify-center hidden">
    <div class="fixed bottom-30 md:bottom-6 z-10 flex items-center justify-between rounded-xl bg-gray-900 px-4 text-sm text-white md:w-[420px] w-[90%] py-1.5">
      <div class="flex items-center gap-2"><input type="checkbox" class="checkbox checkbox--dark" data-action="bulk-select#deselectAll" aria-label="Clear selection" />
        <p data-bulk-select-target="selectionBarText"></p></div>
      <div class="flex items-center gap-1 text-white">
        <TurboFrame id={bulkEditFrame} />
        <a class="p-1.5 rounded-md hover:bg-inverse" href="/transactions/bulk_update/new" aria-label="Edit selected transactions" title="Edit" data-turbo-frame={bulkEditFrame}><Icon name="pencil" /></a>
        <form action="/transactions/bulk_deletion" method="post" data-turbo-confirm="true" data-turbo-frame="_top">
          <button type="button" class="p-1.5 rounded-md hover:bg-inverse" aria-label="Delete selected transactions" title="Delete"
            data-bulk-select-scope-param="bulk_delete" data-action="bulk-select#submitBulkRequest"><Icon name="trash-2" /></button>
        </form>
      </div>
    </div>
  </div>
}
