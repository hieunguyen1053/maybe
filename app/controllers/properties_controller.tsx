import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { decimal } from '../../lib/money'
import { familyToday, InputError } from '../models/application_record'
import { updateCurrentBalance, type Account } from '../models/ledger'
import { createProperty, findProperty, propertyAddressFields, propertyDetailFields, updateProperty, updatePropertyAddress } from '../models/property'
import { propertyFormTitle } from '../views/properties/_form'
import { PropertyDetailsForm } from '../views/properties/_overview_fields'
import { PropertyAddressForm } from '../views/properties/address'
import { PropertyBalanceForm } from '../views/properties/balances'
import { form, redirect, render, type AppContext } from './application_controller'

export const propertyRoutes = new Hono<Environment>()
const turboStream = 'text/vnd.turbo-stream.html'

function validationError(c:AppContext,error:unknown) {
  if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
  return error.message
}

function overviewInput(data: Awaited<ReturnType<typeof form>>) {
  return Object.fromEntries([
    ['name',data['account[name]']], ['subtype',data['account[subtype]']], ['accountable_id',data['account[accountable_attributes][id]']],
    ...propertyDetailFields.map((field)=>[field,data[`account[accountable_attributes][${field}]`]]),
  ])
}

async function renderDetails(c:AppContext,account?:Account,draft?:Record<string,unknown>,error?:string,notice?:string) {
  const year = Number((await familyToday(c.env.DB)).slice(0,4))
  return render(c,propertyFormTitle,<PropertyDetailsForm account={account} year={year} draft={draft} error={error} notice={notice} />,
    error?422:200,{frame:'modal'})
}

async function currentBalance(c:AppContext,account:Account) {
  const [current] = await c.env.COMPUTE.getByName('report').accountsById([account.id])
  return current?.balance ?? account.opening_balance
}

propertyRoutes.get('/properties/new',(c)=>renderDetails(c))
propertyRoutes.get('/properties/:id/edit',async(c)=>renderDetails(c,await findProperty(c.env.DB,c.req.param('id'))))

propertyRoutes.post('/properties',async(c)=>{
  const input = overviewInput(await form(c))
  try {
    const id = await createProperty(c.env.DB,input)
    return redirect(c,`/properties/${id}/balances`)
  } catch (error) {
    return renderDetails(c,undefined,input,validationError(c,error))
  }
})

propertyRoutes.on(['PATCH','PUT','POST'],'/properties/:id',async(c)=>{
  const account = await findProperty(c.env.DB,c.req.param('id'))
  const input = overviewInput(await form(c))
  try {
    const updated = await updateProperty(c.env.DB,account,input)
    if (updated.status!=='active') return redirect(c,`/properties/${account.id}/balances`)
    return renderDetails(c,updated,undefined,undefined,'Property details updated successfully.')
  } catch (error) {
    return renderDetails(c,account,input,validationError(c,error))
  }
})

propertyRoutes.get('/properties/:id/balances',async(c)=>{
  const account = await findProperty(c.env.DB,c.req.param('id'))
  return render(c,propertyFormTitle,<PropertyBalanceForm account={account} balance={await currentBalance(c,account)} />,200,{frame:'modal'})
})

propertyRoutes.on(['PATCH','PUT','POST'],'/properties/:id/update_balances',async(c)=>{
  const account = await findProperty(c.env.DB,c.req.param('id'))
  const data = await form(c)
  const raw = data['account[balance]'] ?? data.balance
  try {
    const amount = decimal(raw===''?'0':raw,'Estimated market value').toFixed()
    await updateCurrentBalance(c.env.DB,account.id,await currentBalance(c,account),amount,c.env.JOBS)
    if (account.status!=='active') return redirect(c,`/properties/${account.id}/address`)
    return render(c,propertyFormTitle,<PropertyBalanceForm account={account} balance={amount} notice="Balance updated successfully." />,200,{frame:'modal'})
  } catch (error) {
    const message = validationError(c,error)
    return render(c,propertyFormTitle,<PropertyBalanceForm account={account} balance={typeof raw==='string'?raw:''} error={message} />,422,{frame:'modal'})
  }
})

propertyRoutes.get('/properties/:id/address',async(c)=>{
  const account = await findProperty(c.env.DB,c.req.param('id'))
  return render(c,propertyFormTitle,<PropertyAddressForm account={account} />,200,{frame:'modal'})
})

propertyRoutes.on(['PATCH','PUT','POST'],'/properties/:id/update_address',async(c)=>{
  const account = await findProperty(c.env.DB,c.req.param('id'))
  const data = await form(c)
  const input = Object.fromEntries(propertyAddressFields.map((field)=>[field,data[`property[address_attributes][${field}]`]]))
  try {
    const updated = await updatePropertyAddress(c.env.DB,account,input)
    if (account.status==='draft' && updated.status==='active') {
      const destination = `/accounts/${account.id}`
      if (c.req.header('Accept')?.includes(turboStream)) {
        return c.html(<turbo-stream action="redirect" target={destination}><template></template></turbo-stream>,200,
          {'Content-Type':`${turboStream}; charset=UTF-8`,'Cache-Control':'no-store'})
      }
      return redirect(c,destination)
    }
    return render(c,propertyFormTitle,<PropertyAddressForm account={updated} notice="Address updated successfully." />,200,{frame:'modal'})
  } catch (error) {
    const message = validationError(c,error)
    return render(c,propertyFormTitle,<PropertyAddressForm account={account} draft={input} error={message} />,422,{frame:'modal'})
  }
})
