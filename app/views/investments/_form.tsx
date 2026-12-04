import { investmentSubtypes } from '../../models/investment'
import { AccountSubtypeField, ManualAccountForm, type AccountEditor } from '../accounts/_manual_form'

export function InvestmentForm(props:AccountEditor) {
  return <ManualAccountForm {...props} accountableType="Investment">
    <AccountSubtypeField account={props.account} draft={props.draft} prompt="Select investment type" options={investmentSubtypes} />
  </ManualAccountForm>
}
