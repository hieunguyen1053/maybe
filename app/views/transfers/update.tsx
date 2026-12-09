import { ActivityEntry } from '../../components/UI/account/activity_entry'
import { TransactionRow, TransferMatchActions, type TransactionListItem } from '../transactions/_table'
import { TransactionCategory } from '../transactions/_transaction_category'
import { transferErrorId } from './show'

export function TransferUpdate({id,entries,accountActivity}:{id:string;entries:TransactionListItem[];accountActivity:boolean}) {
  return <>
    {entries.map((entry)=><>
      <turbo-stream action="replace" target={`entry_${entry.id}`}><template>
        {accountActivity?<ActivityEntry entry={entry} />:<TransactionRow entry={entry} />}
      </template></turbo-stream>
      <turbo-stream action="replace" target={`category_menu_transaction_${entry.transaction_id??entry.id}`}><template>
        <TransactionCategory entry={entry} />
      </template></turbo-stream>
      <turbo-stream action="replace" target={`transfer_match_transaction_${entry.transaction_id??entry.id}`}><template>
        <TransferMatchActions entry={entry} />
      </template></turbo-stream>
    </>)}
    <turbo-stream action="update" target={transferErrorId(id)}><template></template></turbo-stream>
  </>
}
