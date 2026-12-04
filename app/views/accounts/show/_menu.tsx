import { Menu, type MenuItem } from '../../../components/DS/menu'
import type { Account } from '../../../models/ledger'
import { resourceDeletionConfirm } from '../../layouts/application'

export function AccountMenu({account,editPath}:{account:Account;editPath:string}) {
  const items:MenuItem[] = [{text:'Edit',href:editPath,icon:'pencil-line',frame:'modal'}]
  if (account.type!=='crypto') {
    const params = new URLSearchParams({
      'import[type]':account.type==='investment'?'TradeImport':'TransactionImport',
      'import[account_id]':account.id,
    })
    items.push({text:'Import transactions',href:'/imports?'+params,icon:'download',frame:'_top'})
  }
  items.push({text:'Delete account',href:'/accounts/'+account.id,icon:'trash-2',method:'delete',
    confirm:resourceDeletionConfirm('account',true),frame:'_top'})
  return <Menu items={items} label="Account menu" testid="account-menu" />
}
