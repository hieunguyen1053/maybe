import { Buttonish, Dialog, Icon } from '../../components/DS/buttonish'
import type { Account, Entry } from '../../models/ledger'
import type { TransferMatchEntry } from '../../models/transfer/matcher'
import { formatMoney, Money } from '../../../lib/money'
import { Notice, Select } from '../layouts/application'
import { MatchingFields, type MatchSelection } from './_matching_fields'

function entryOption(entry: Entry & { account_name: string },locale='en') {
  return { value:entry.id, label:[entry.date, formatMoney(entry.amount,entry.currency,{locale}), entry.account_name, entry.name].join(' • ') }
}

export function TransferMatchModal({ entry, candidates, accounts, selection = {}, error,locale='en' }: {
  entry: TransferMatchEntry; candidates: (Entry & { account_name: string })[]; accounts: Pick<Account, 'id' | 'name'>[]
  selection?: MatchSelection; error?: string;locale?:string
}) {
  const outgoing = new Money(entry.amount).gt(0)
  const choose = <MatchingFields candidates={candidates.map((candidate)=>entryOption(candidate,locale))} accounts={accounts.map(({ id, name }) => ({ value:id, label:name }))} selection={selection} />
  const fixed = <Select name="transfer_match[entry_id]" label={outgoing ? 'Outflow transaction' : 'Inflow transaction'}
    options={[entryOption(entry,locale)]} selected={entry.id} disabled />
  return <Dialog title="Match transfer or payment">
    <form method="post" action={`/transactions/${entry.id}/transfer_match`} data-turbo-frame="_top" class="space-y-8">
      <Notice message={error} error />
      {entry.transfer_id ? <p class="text-sm text-secondary">This transaction already belongs to a transfer.</p> : <>
        <section class="space-y-2">
          <h2 class="text-sm font-medium text-primary">{outgoing ? `From account: ${entry.account_name}` : 'From account'}</h2>
          {outgoing ? fixed : choose}
        </section>
        <div class="flex justify-center py-2"><Icon name="arrow-down" /></div>
        <section class="space-y-2">
          <h2 class="text-sm font-medium text-primary">{outgoing ? 'To account' : `To account: ${entry.account_name}`}</h2>
          {outgoing ? choose : fixed}
        </section>
        <Buttonish type="submit" classes="w-full justify-center">Create transfer match</Buttonish>
      </>}
    </form>
  </Dialog>
}
