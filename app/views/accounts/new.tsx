import type { Child } from 'hono/jsx'
import { Dialog, FilledIcon, Icon } from '../../components/DS/buttonish'
import { accountables } from '../../models/account/accountable'

const itemClass = 'flex items-center gap-4 w-full text-center focus:outline-hidden hover:bg-surface-hover focus:bg-surface-hover fg-primary border border-transparent rounded-lg p-2'
const keyClass = 'flex h-5 min-w-5 items-center justify-center rounded-md bg-alpha-black-50 px-1'
const typeOrder = ['depository','investment','crypto','property','vehicle','credit_card','loan','other_asset','other_liability'] as const
export const accountTypeTitle = 'What would you like to add?'
export const accountMethodTitle = 'How would you like to add it?'

function PickerOptions({children}:{children?:Child}) {
  return <div data-controller="list-keyboard-navigation">
    <button type="button" hidden data-controller="hotkey" data-hotkey="k,K,ArrowUp,ArrowLeft" data-action="list-keyboard-navigation#focusPrevious">Previous</button>
    <button type="button" hidden data-controller="hotkey" data-hotkey="j,J,ArrowDown,ArrowRight" data-action="list-keyboard-navigation#focusNext">Next</button>
    <div class="text-sm">{children}</div>
    <div class="hidden md:flex items-center gap-x-5 border-t border-alpha-black-25 px-2 pt-4 mt-2 text-secondary text-sm">
      <div class="flex items-center gap-2"><span>Select</span><kbd class={keyClass}><Icon name="corner-down-left" size="sm" /></kbd></div>
      <div class="flex items-center gap-2"><span>Navigate</span><kbd class={keyClass}><Icon name="arrow-up" size="sm" /></kbd>
        <kbd class={keyClass}><Icon name="arrow-down" size="sm" /></kbd></div>
      <div class="ml-auto flex items-center gap-2"><button type="button" data-action="DS--dialog#close">Close</button><kbd class={keyClass}>ESC</kbd></div>
    </div>
  </div>
}

export function AccountTypePicker({ classification, returnTo }: { classification?: string; returnTo?: string }) {
  const tail = returnTo ? '&return_to=' + encodeURIComponent(returnTo) : ''
  const filter = classification==='asset' || classification==='liability' ? classification : undefined
  const items = typeOrder.map((type)=>accountables.find((item)=>item.type===type)!).filter((item)=>!filter||item.classification===filter)
  return <Dialog title={accountTypeTitle}>
    <PickerOptions>
      {items.map((account)=><a href={'/'+account.path+'/new?step=method_select'+tail} class={itemClass} data-turbo-frame="modal">
        <FilledIcon icon={account.icon} color={account.color} />{account.singular}
      </a>)}
      {!returnTo && <form method="post" action="/imports?import%5Btype%5D=AccountImport" data-turbo-frame="_top">
        <button type="submit" class={itemClass}><FilledIcon icon="download" color="#F79009" />Import accounts</button>
      </form>}
    </PickerOptions>
  </Dialog>
}

export function AccountMethodPicker({ item, returnTo }: { item: typeof accountables[number]; returnTo?: string }) {
  const tail = returnTo ? '?return_to=' + encodeURIComponent(returnTo) : ''
  return <Dialog title={accountMethodTitle} backHref={'/accounts/new'+tail}>
    <PickerOptions><a href={'/'+item.path+'/new'+tail} class={itemClass} data-turbo-frame="modal">
      <FilledIcon icon="keyboard" />Enter account balance
    </a></PickerOptions>
  </Dialog>
}
