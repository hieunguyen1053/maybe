import { Hono } from 'hono'
import { date, InputError, sql, today } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { deleteEntry, getAccount, getEntry, saveValuation, type Entry } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { Field, Heading, Panel, PostButton } from '../views/layouts/application'
import { formatMoney, Money, decimal } from '../../lib/money'

export const valuationRoutes = new Hono<Environment>()

function inputValue(data:Record<string,string|string[]>,key:string) {
  return data[`entry[${key}]`] ?? data[key]
}

async function confirmation(c:Parameters<typeof render>[0],data:Record<string,string|string[]>,existing?:Entry) {
  const accountId=inputValue(data,'account_id') ?? existing?.account_id
  const account=await getAccount(c.env.DB,accountId)
  const day=date(typeof inputValue(data,'date')==='string' ? inputValue(data,'date') as string : existing?.date ?? today())
  if(day>today()) throw new InputError('Balance date cannot be in the future.')
  const amount=decimal(inputValue(data,'amount') ?? existing?.amount,'Balance').toFixed()
  const target=new Money(amount)
  const baselineDate=existing?.date ?? day
  const [before,atTarget]=await Promise.all([
    c.env.COMPUTE.getByName('report').reportAt(baselineDate),
    c.env.COMPUTE.getByName('report').reportAt(day),
  ])
  const old=before.accounts.find((item)=>item.id===account.id)
  const next=atTarget.accounts.find((item)=>item.id===account.id)
  const oldBalance=new Money(old?.balance ?? account.opening_balance)
  const oldCash=new Money(old?.cash ?? account.opening_balance)
  const currentAtTarget=new Money(next?.balance ?? account.opening_balance)
  const cashAtTarget=new Money(next?.cash ?? account.opening_balance)
  const newCash=cashAtTarget.plus(target.minus(currentAtTarget))
  const postPath=existing ? `/valuations/${existing.id}` : '/valuations'
  return render(c,'Confirm new balance',<Dialog title="Confirm balance adjustment">
    <div class="space-y-4">
      <p class="text-sm text-secondary">Review how this reconciliation changes the account balance.</p>
      <Panel title={account.name}><dl class="space-y-3 text-sm">
        <div class="flex justify-between"><dt class="text-secondary">Date</dt><dd>{day}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Balance before</dt><dd>{formatMoney(oldBalance,account.currency)}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">New balance</dt><dd>{formatMoney(target,account.currency)}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Cash before</dt><dd>{formatMoney(oldCash,account.currency)}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Cash after</dt><dd>{formatMoney(newCash,account.currency)}</dd></div>
      </dl></Panel>
      <form method="post" action={postPath} data-turbo-frame="_top" class="space-y-3">
        <input type="hidden" name="entry[account_id]" value={account.id} />
        <input type="hidden" name="entry[date]" value={day} />
        <input type="hidden" name="entry[amount]" value={amount} />
        {existing && <input type="hidden" name="entry[notes]" value={String(inputValue(data,'notes') ?? existing.notes ?? '')} />}
        <Buttonish type="submit" classes="w-full justify-center">Confirm balance</Buttonish>
        <a class="button-secondary block text-center" href={existing ? `/valuations/${existing.id}` : `/valuations/new?account_id=${account.id}`} data-turbo-frame="modal">Edit</a>
      </form>
    </div>
  </Dialog>,200,{frame:'modal'})
}

valuationRoutes.get('/valuations/new',async(c)=>{
  const account=await getAccount(c.env.DB,c.req.query('account_id'))
  return render(c,'New balance',<Dialog title="Set account balance">
    <form method="post" action="/valuations/confirm_create" class="space-y-3">
      <input type="hidden" name="entry[account_id]" value={account.id} />
      <Field name="entry[date]" label="Date" type="date" value={today()} required />
      <Field name="entry[amount]" label="Balance" inputMode="decimal" required />
      <Buttonish type="submit">Continue</Buttonish>
    </form>
  </Dialog>,200,{frame:'modal'})
})

valuationRoutes.post('/valuations/confirm_create',async(c)=>confirmation(c,await form(c)))
valuationRoutes.post('/valuations/:id/confirm_update',async(c)=>{
  const entry=await getEntry(c.env.DB,c.req.param('id'))
  if(entry.kind!=='valuation') throw new InputError('Valuation not found.',404)
  return confirmation(c,await form(c),entry)
})
valuationRoutes.post('/valuations',async(c)=>{
  const data=await form(c)
  await saveValuation(c.env.DB,{
    account_id:inputValue(data,'account_id'),date:inputValue(data,'date'),amount:inputValue(data,'amount'),notes:inputValue(data,'notes'),
  })
  return redirect(c,'/accounts/'+String(inputValue(data,'account_id')),'Account balance updated')
})

valuationRoutes.get('/valuations/:id',async(c)=>{
  const entry=await getEntry(c.env.DB,c.req.param('id'))
  if(entry.kind!=='valuation') throw new InputError('Valuation not found.',404)
  return render(c,'Edit balance',<><Heading title="Edit balance" /><Panel>
    <form method="post" action={`/valuations/${entry.id}/confirm_update`} class="grid max-w-xl gap-3">
      <input type="hidden" name="entry[account_id]" value={entry.account_id} />
      <Field name="entry[date]" label="Date" type="date" value={entry.date} required />
      <Field name="entry[amount]" label="Balance" value={entry.amount} inputMode="decimal" required />
      <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span><textarea name="entry[notes]">{entry.notes ?? ''}</textarea></label>
      <Buttonish type="submit">Continue</Buttonish>
    </form></Panel>
    <Panel title="Details"><form method="post" action={`/valuations/${entry.id}`} data-controller="auto-submit-form"
      data-auto-submit-form-trigger-event-value="blur" class="grid gap-2">
      <input type="hidden" name="account_id" value={entry.account_id} />
      <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span><textarea name="notes" rows={5}
        data-auto-submit-form-target="auto">{entry.notes ?? ''}</textarea></label>
    </form></Panel>
    <Panel><PostButton action={`/valuations/${entry.id}/delete`} danger>Delete balance</PostButton></Panel></>,200,{frame:'modal'})
})
valuationRoutes.on(['PUT','PATCH','POST'],'/valuations/:id',async(c)=>{
  const entry=await getEntry(c.env.DB,c.req.param('id'))
  if(entry.kind!=='valuation') throw new InputError('Valuation not found.',404)
  const data=await form(c)
  const accountId=inputValue(data,'account_id') ?? entry.account_id
  const dateValue=inputValue(data,'date'),amountValue=inputValue(data,'amount')
  if(dateValue===undefined && amountValue===undefined) {
    const notes=inputValue(data,'notes')
    if(typeof notes==='string') await sql(c.env.DB,'UPDATE entries SET notes=?,updated_at=? WHERE id=?',notes,new Date().toISOString(),entry.id).run()
    return c.body(null,200)
  }
  await saveValuation(c.env.DB,{account_id:accountId,date:dateValue ?? entry.date,
    amount:amountValue ?? entry.amount,notes:inputValue(data,'notes')},entry.id)
  return redirect(c,'/accounts/'+String(accountId),'Account balance updated')
})
valuationRoutes.post('/valuations/:id/delete',async(c)=>{
  const entry=await getEntry(c.env.DB,c.req.param('id'))
  if(entry.kind!=='valuation') throw new InputError('Valuation not found.',404)
  await deleteEntry(c.env.DB,entry.id)
  return redirect(c,'/accounts/'+entry.account_id)
})
