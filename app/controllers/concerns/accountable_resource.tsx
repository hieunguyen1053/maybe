import { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import type { Environment } from '../../../config/worker_types'
import { familyCurrency, first, InputError } from '../../models/application_record'
import { accountables, accountableTypeNames } from '../../models/account/accountable'
import { saveManualAccount, type ExistingManualAccount, type ManualAccountType } from '../../models/account/manual_form'
import type { Account } from '../../models/ledger'
import type { JobQueue } from '../../jobs/dispatch'
import { currency as validCurrency } from '../../../lib/money'
import { AccountMethodPicker, accountMethodTitle } from '../../views/accounts/new'
import { ManualAccountForm, type AccountEditor } from '../../views/accounts/_manual_form'
import { backPath, form, redirect, render, returnPath, type AppContext } from '../application_controller'

export function manualAccountRoutes({ type, fields = [], save, editor, methodPicker = true, title }: {
  type:ManualAccountType; fields?:string[]; methodPicker?:boolean; title?:string
  save?:(db:D1Database,input:Record<string,unknown>,existing?:ExistingManualAccount,queue?:JobQueue)=>Promise<string>
  editor?:(props:AccountEditor,c:AppContext)=>Child|Promise<Child>
}) {
  const routes = new Hono<Environment>()
  const accountable = accountables.find((item)=>item.type===type)!
  const path = `/${accountable.path}`
  const name = accountable.singular.toLowerCase()
  const notice = `${type[0].toUpperCase()}${type.slice(1).replaceAll('_',' ')} account`

  async function existingAccount(c:AppContext,id:string) {
    const account = await first<Account>(c.env.DB,`SELECT * FROM visible_accounts WHERE id=? AND type=?
      AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,id,type)
    if (!account) throw new InputError('Account not found.',404)
    const [calculated] = await c.env.COMPUTE.getByName('report').accountsById([id])
    return {account,currentBalance:calculated?.balance ?? account.opening_balance}
  }

  async function accountEditor(c:AppContext, existing?:ExistingManualAccount, draft?:Record<string,unknown>, error?:string, returnTo?:string) {
    const account = existing?.account
    let currency = account?.currency ?? await familyCurrency(c.env.DB)
    if (!account && draft?.currency) {
      try { currency = validCurrency(draft.currency) } catch { /* Render the household currency for invalid submissions. */ }
    }
    const heading = account ? `Edit ${account.name}` : title ?? `Enter ${name} details`
    const props = {title:heading,path,account,currency,balance:existing?.currentBalance,error,draft,returnTo}
    const content = editor ? await editor(props,c) : <ManualAccountForm {...props} accountableType={accountableTypeNames[type]} />
    return render(c,heading,content,error ? 422 : 200,{frame:'modal'})
  }

  routes.get(`${path}/new`,(c)=>{
    const returnTo = returnPath(c.req.query('return_to'))
    return methodPicker && c.req.query('step')==='method_select'
      ? render(c,accountMethodTitle,<AccountMethodPicker item={accountable} returnTo={returnTo} />,200,{frame:'modal'})
      : accountEditor(c,undefined,undefined,undefined,returnTo)
  })
  routes.get(`${path}/:id/edit`,async(c)=>accountEditor(c,await existingAccount(c,c.req.param('id'))))

  async function write(c:AppContext, existing?:ExistingManualAccount) {
    const data = await form(c)
    const input = Object.fromEntries([
      ...['name','balance','currency','subtype'].map((key)=>[key,data[`account[${key}]`]]),
      ...fields.map((key)=>[key,data[`account[accountable_attributes][${key}]`]]),
      ['accountable_id',data['account[accountable_attributes][id]']],
    ])
    const returnTo = returnPath(data['account[return_to]'])
    try {
      const id = save ? await save(c.env.DB,input,existing,c.env.JOBS)
        : await saveManualAccount(c.env.DB,input,type,{},existing,undefined,c.env.JOBS)
      const destination = `/accounts/${id}`
      return existing ? redirect(c,backPath(c,destination),`${notice} updated`) : redirect(c,returnTo ?? destination,`${notice} created`)
    } catch (error) {
      if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
      return accountEditor(c,existing,input,error.message,returnTo)
    }
  }

  routes.post(path,(c)=>write(c))
  routes.on(['PATCH','PUT','POST'],`${path}/:id`,async(c)=>write(c,await existingAccount(c,c.req.param('id'))))
  return routes
}
