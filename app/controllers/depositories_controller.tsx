import { DepositoryForm } from '../views/depositories/_form'
import { manualAccountRoutes } from './concerns/accountable_resource'

export const depositoryRoutes = manualAccountRoutes({type:'depository',title:'Enter account balance',editor:DepositoryForm})
