import { familyCurrency } from '../models/application_record'
import { saveLoan } from '../models/loan'
import { LoanForm } from '../views/loans/_form'
import { manualAccountRoutes } from './concerns/accountable_resource'

export const loanRoutes = manualAccountRoutes({
  type:'loan',fields:['initial_balance','interest_rate','rate_type','term_months'],save:saveLoan,
  editor:async (props,c)=><LoanForm {...props} originalCurrency={await familyCurrency(c.env.DB)} />,
})
