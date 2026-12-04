import { Buttonish, Icon } from '../../components/DS/buttonish'
import { Toggle } from '../../components/DS/toggle'
import { budgetParam, type Budget } from '../../models/budget'
import { MoneyField } from '../layouts/application'

export function BudgetEdit({budget,estimates}:{budget:Budget;estimates:{income:string;spending:string}}) {
  const path = '/budgets/'+budgetParam(budget.month)
  return <div class="space-y-4">
    <div class="text-center space-y-2">
      <h1 class="text-3xl text-primary font-medium">Setup your budget</h1>
      <p class="text-secondary text-sm max-w-sm mx-auto">Enter your monthly earnings and planned spending below to setup your budget.</p>
    </div>
    <form method="post" action={path} data-controller="budget-form" class="mx-auto max-w-lg space-y-3">
      <input type="hidden" name="_method" value="patch" />
      <MoneyField name="budget[budgeted_spending]" id="budget_budgeted_spending" label="Budgeted spending"
        value={budget.budgeted_spending??''} currency={budget.currency} disableCurrency required />
      <MoneyField name="budget[expected_income]" id="budget_expected_income" label="Expected income"
        value={budget.expected_income??''} currency={budget.currency} disableCurrency required />
      <div class="border border-tertiary rounded-lg p-3 flex gap-2">
        <Icon name="sparkles" />
        <div class="space-y-1 grow text-sm">
          <h4 class="text-primary">Autosuggest income &amp; spending budget</h4>
          <p class="text-secondary">This will be based on transaction history. AI can make mistakes, verify before continuing.</p>
        </div>
        <Toggle id="auto_fill" label="Autosuggest income and spending budget" input={{
          'data-action':'change->budget-form#toggleAutoFill',
          'data-budget-form-income-param':JSON.stringify({key:'budget_expected_income',value:estimates.income}),
          'data-budget-form-spending-param':JSON.stringify({key:'budget_budgeted_spending',value:estimates.spending}),
        }} />
      </div>
      <Buttonish type="submit" classes="w-full justify-center">Continue</Buttonish>
    </form>
  </div>
}
