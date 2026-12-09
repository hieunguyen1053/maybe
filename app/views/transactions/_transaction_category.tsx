import { Icon, safeIconName, TurboFrame } from '../../components/DS/buttonish'
import { Menu } from '../../components/DS/menu'
import { workerColorLabelStyle } from '../shared/color_contrast'
import type { TransactionListItem } from './_table'

export const categoryDropdownId = (id:string)=>`category_dropdown_${id}`

export function transferDestinationType(entry:TransactionListItem) {
  const inflow = entry.inflow_entry_id ? entry.inflow_entry_id===entry.id : entry.amount.startsWith('-')
  return inflow?entry.account_type:entry.other_type
}

export function transactionCategoryEditable(entry:TransactionListItem) {
  return entry.kind==='transaction' || Boolean(entry.transfer_id && transferDestinationType(entry)==='loan')
}

export function TransactionCategory({entry}:{entry:TransactionListItem}) {
  const editable = transactionCategoryEditable(entry)
  const destination = transferDestinationType(entry)
  const payment = destination && ['credit_card','loan','other_liability'].includes(destination)
  const name = editable ? entry.category_name??'Uncategorized' : payment?'Payment':'Transfer'
  const color = editable ? entry.category_color??'#737373' : payment?'#db5a54':'#444CE7'
  const symbol = editable ? safeIconName(entry.category_icon??'tag') : 'arrow-right-left'
  const tint = `color-mix(in oklab, ${color} 10%, transparent)`
  const badge = <span class="worker-color-label flex items-center gap-1 rounded-full border px-1.5 py-1 text-sm font-medium"
    style={`${workerColorLabelStyle(color)};background-color:${tint};border-color:${tint}`}><Icon name={symbol} size="sm" color="current" />
    <span class="truncate">{name}</span></span>
  const params = new URLSearchParams({transaction_id:entry.transaction_id??entry.id})
  if (entry.category_id) params.set('category_id',entry.category_id)
  return <div id={`category_menu_transaction_${entry.transaction_id??entry.id}`}>
    {editable ? <Menu items={[]} variant="button" label={`Change category for ${entry.name}`} buttonContent={badge}
      buttonClass="max-w-full rounded-full text-left hover:opacity-80">
      <TurboFrame id={categoryDropdownId(entry.id)} source={`/category/dropdown?${params}`} loading="lazy">
        <p class="p-4 text-sm text-secondary animate-pulse">Loading categories…</p>
      </TurboFrame>
    </Menu> : badge}
  </div>
}
