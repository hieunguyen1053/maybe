import { manualAccountRoutes } from './concerns/accountable_resource'

export const otherAssetRoutes = manualAccountRoutes({type:'other_asset',title:'Enter asset details',methodPicker:false})
