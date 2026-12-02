import { InvestmentForm } from '../views/investments/_form'
import { manualAccountRoutes } from './concerns/accountable_resource'

export const investmentRoutes = manualAccountRoutes({type:'investment',title:'Enter account balance',editor:InvestmentForm})
