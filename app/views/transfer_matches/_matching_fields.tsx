import { Select } from '../layouts/application'

type Option = { value: string; label: string }
export type MatchSelection = { method?: string; target?: string; match?: string }

export function MatchingFields({ candidates, accounts, selection }: { candidates: Option[]; accounts: Option[]; selection: MatchSelection }) {
  const targetAccount = <Select name="transfer_match[target_account_id]" label="Target account"
    options={accounts} selected={selection.target} required />
  if (!candidates.length) return <>
    <p class="text-sm text-secondary">We couldn't find any transactions to match from your other accounts. Select an account to create the matching transaction.</p>
    <input type="hidden" name="transfer_match[method]" value="new" />
    {targetAccount}
  </>

  const createNew = selection.method === 'new'
  return <div data-controller="transfer-match" class="space-y-2">
    <p class="text-sm text-secondary">Select a method for matching your transactions.</p>
    <Select name="transfer_match[method]" label="Matching method" selected={createNew ? 'new' : 'existing'}
      options={[{ label:'Match existing transaction (recommended)', value:'existing' }, { label:'Create new transaction', value:'new' }]}
      data-action="change->transfer-match#update" />
    <fieldset data-transfer-match-target="existingSelect" class={createNew ? 'hidden' : undefined} disabled={createNew}>
      <Select name="transfer_match[matched_entry_id]" label="Matching transaction" options={candidates} selected={selection.match} required />
    </fieldset>
    <fieldset data-transfer-match-target="newSelect" class={createNew ? undefined : 'hidden'} disabled={!createNew}>
      {targetAccount}
    </fieldset>
  </div>
}
