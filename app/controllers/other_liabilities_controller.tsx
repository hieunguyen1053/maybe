import { manualAccountRoutes } from './concerns/accountable_resource'

export const otherLiabilityRoutes = manualAccountRoutes({type:'other_liability',title:'Enter liability details',methodPicker:false})
