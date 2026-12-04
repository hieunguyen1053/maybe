import { familyCurrency } from '../models/application_record'
import { saveCreditCard } from '../models/credit_card'
import { CreditCardForm } from '../views/credit_cards/_form'
import { manualAccountRoutes } from './concerns/accountable_resource'

export const creditCardRoutes = manualAccountRoutes({
  type:'credit_card',fields:['available_credit','minimum_payment','apr','expiration_date','annual_fee'],save:saveCreditCard,
  editor:async (props,c)=><CreditCardForm {...props} originalCurrency={await familyCurrency(c.env.DB)} />,
})
