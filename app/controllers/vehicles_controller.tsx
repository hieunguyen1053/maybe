import { familyToday } from '../models/application_record'
import { saveVehicle } from '../models/vehicle'
import { VehicleForm } from '../views/vehicles/_form'
import { manualAccountRoutes } from './concerns/accountable_resource'

export const vehicleRoutes = manualAccountRoutes({
  type:'vehicle', fields:['make','model','year','mileage_value','mileage_unit'], save:saveVehicle, methodPicker:false,
  editor:async (props,c)=>{
    const year = Number((await familyToday(c.env.DB)).slice(0,4))
    return <VehicleForm {...props} maxYear={year+1} />
  },
})
