import { firstAccountValuation } from '../models/ledger'
import { saveLoan } from '../models/loan'
import { LoanForm } from '../views/loans/_form'
import { manualAccountRoutes } from './concerns/accountable_resource'

export const loanRoutes = manualAccountRoutes({
  type:'loan',fields:['initial_balance','interest_rate','rate_type','term_months'],save:saveLoan,
  editor:async (props,c)=>{
    const valuation = props.account && await firstAccountValuation(c.env.DB,props.account.id)
    return <LoanForm {...props} original={valuation?.amount ?? props.balance} />
  },
})
