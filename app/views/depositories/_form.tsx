import { depositorySubtypes } from '../../models/depository'
import { AccountSubtypeField, ManualAccountForm, type AccountEditor } from '../accounts/_manual_form'

export function DepositoryForm(props:AccountEditor) {
  return <ManualAccountForm {...props} accountableType="Depository">
    <AccountSubtypeField account={props.account} draft={props.draft} prompt="Select account type" options={depositorySubtypes} />
  </ManualAccountForm>
}
