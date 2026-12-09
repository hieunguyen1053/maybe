import { InputError } from '../models/application_record'
import { form, jsonObject, type AppContext } from './application_controller'

export async function budgetParams(c:AppContext,resource:'budget'|'budget_category') {
  const contentType = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (contentType==='application/json') {
    const data = (await jsonObject(c))[resource]
    if (data && typeof data==='object' && !Array.isArray(data) && Object.keys(data).length) {
      return data as Record<string,unknown>
    }
  } else if (contentType==='application/x-www-form-urlencoded' || contentType==='multipart/form-data') {
    const data = await form(c)
    const prefix = resource+'['
    if (Object.keys(data).some((key)=>key.startsWith(prefix))) {
      return Object.fromEntries(['expected_income','budgeted_spending'].map((key)=>{
        const value = data[`${prefix}${key}]`]
        return [key,Array.isArray(value)?value.at(-1):value]
      }))
    }
  }
  throw new InputError('Required budget parameters are missing or invalid.',400)
}
