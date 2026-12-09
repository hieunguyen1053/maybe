import { saveManualAccount, type ExistingManualAccount } from './account/manual_form'
import { storedInteger } from './application_record'
import { formatMeasurement } from './measurement'
import type { JobQueue } from '../jobs/dispatch'

export const defaultMileageUnit = 'mi'
export const vehicleMileageUnits = [{ value:'mi', label:'Miles' }, { value:'km', label:'Kilometers' }]

export function vehicleMileage(details: Record<string,unknown>) {
  return formatMeasurement(details.mileage_value,details.mileage_unit ?? defaultMileageUnit)
}

export const vehicleDetailParsers = {
  make: (value:string) => value,
  model: (value:string) => value,
  year: (value:string) => storedInteger(value,'Year'),
  mileage_value: (value:string) => storedInteger(value,'Mileage'),
  mileage_unit: (value:string) => value,
}

export function saveVehicle(db: D1Database, input: Record<string,unknown>, existing?: ExistingManualAccount, queue?:JobQueue) {
  const details = !existing && input.mileage_unit === undefined ? {...input,mileage_unit:defaultMileageUnit} : input
  return saveManualAccount(db,details,'vehicle',vehicleDetailParsers,existing,undefined,queue,['year','mileage_value'])
}
