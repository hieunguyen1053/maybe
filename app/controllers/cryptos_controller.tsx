import { manualAccountRoutes } from './concerns/accountable_resource'

export const cryptoRoutes = manualAccountRoutes({type:'crypto',title:'Enter account balance'})
