import { Hono, type Context } from 'hono'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { unmatchTransfer } from '../models/transfer/matcher'
import { TransactionTypeTabs } from '../views/transactions/new'
import { first, InputError, rows, sql, today, touchLedger } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { allAccounts, saveTransfer, type Entry } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { accountOptions, Field, Select } from '../views/layouts/application'
import { formatMoney, Money } from '../../lib/money'

export const transferRoutes = new Hono<Environment>()

transferRoutes.get('/transfers/new', async (c) => {
  const accounts=await allAccounts(c.env.DB)
  return render(c, 'New transfer', <Dialog title="New transfer">
    <TransactionTypeTabs active="transfer" />
    {accounts.length>=2 ? <form method="post" action="/transfers" data-turbo-frame="_top" class="space-y-4">
      <Select name="from_account_id" label="From" required placeholder="Select an account" options={accountOptions(accounts)} />
      <Select name="to_account_id" label="To" required placeholder="Select an account" options={accountOptions(accounts)} />
      <Field name="amount" label="Amount" inputMode="decimal" required />
      <Field name="date" label="Date" type="date" value={today()} required />
      <Buttonish type="submit">Save</Buttonish>
    </form> : <a class="button" href="/accounts/new" data-turbo-frame="modal">New account</a>}
  </Dialog>,200,{frame:'modal'})
})

transferRoutes.get('/transfers/:id', async (c) => {
  const id=c.req.param('id')
  const transfer=await first<{id:string;name:string;date:string;notes:string|null;source:string;payment_type:string}>(
    c.env.DB,'SELECT * FROM transfers WHERE id=?',id)
  if(!transfer) return c.notFound()
  const entries=await rows<Entry & {account_name:string;account_type:string}>(c.env.DB,
    'SELECT e.*,a.name AS account_name,a.type AS account_type FROM entries e JOIN accounts a ON a.id=e.account_id WHERE e.transfer_id=?',id)
  const outflow=entries.find((entry)=>!entry.amount.startsWith('-'))
  const inflow=entries.find((entry)=>entry.amount.startsWith('-'))
  if(!outflow || !inflow) throw new InputError('Transfer details are incomplete.')
  const category=await first<{id:string;name:string}>(c.env.DB,'SELECT id,name FROM categories WHERE id=?',outflow.category_id)
  const categories=(await rows<{id:string;name:string}>(c.env.DB,"SELECT id,name FROM categories WHERE classification='expense' ORDER BY name"))
    .map((category)=>({value:category.id,label:category.name}))
  const title=formatMoney(new Money(inflow.amount).abs(),inflow.currency)
  return render(c, 'Transfer', <Dialog title={title} subtitle={transfer.name} variant="drawer">
    <div class="space-y-4">
      <section class="pb-4 px-3 pt-2 text-sm space-y-3 text-primary">
        <div class="space-y-3">
          <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">From</dt>
            <dd class="font-medium"><a href={'/accounts/'+outflow.account_id}>{outflow.account_name}</a></dd></dl>
          <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Date</dt><dd class="font-medium">{new Date(outflow.date + 'T00:00:00Z').toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'})}</dd></dl>
          <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Amount</dt>
            <dd class="font-medium text-red-500">{formatMoney(outflow.amount,outflow.currency)}</dd></dl>
        </div>
        <hr class="border-tertiary my-2" />
        <div class="space-y-3">
          <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">To</dt>
            <dd class="font-medium"><a href={'/accounts/'+inflow.account_id}>{inflow.account_name}</a></dd></dl>
          <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Date</dt><dd class="font-medium">{new Date(inflow.date + 'T00:00:00Z').toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'})}</dd></dl>
          <dl class="flex items-center gap-2 justify-between"><dt class="text-secondary">Amount</dt>
            <dd class="font-medium text-green-500">+{formatMoney(new Money(inflow.amount).abs(),inflow.currency)}</dd></dl>
        </div>
      </section>
      <details class="group" open><summary class="px-3 py-2 rounded-xl cursor-pointer bg-surface text-sm font-medium">Details</summary>
        <form method="post" action={'/transfers/'+id} data-turbo-frame="_top" data-controller="auto-submit-form" class="space-y-2 mt-3">
          <input type="hidden" name="_method" value="patch" />
          {transfer.payment_type==='loan_payment' && <Select name="transfer[category_id]" label="Category" options={categories}
            placeholder="Uncategorized" selected={category?.id} data-auto-submit-form-target="auto" />}
          <div class="form-field"><label class="form-field__label" for="transfer_notes">Notes</label>
            <textarea class="form-field__input" id="transfer_notes" name="transfer[notes]" rows={5} data-auto-submit-form-target="auto">{transfer.notes ?? ''}</textarea></div>
        </form>
      </details>
      <details class="group"><summary class="px-3 py-2 rounded-xl cursor-pointer bg-surface text-sm font-medium">Settings</summary>
        <div class="pb-4"><div class="flex items-center justify-between gap-2 p-3">
          <div class="text-sm space-y-1"><h4 class="text-primary">Delete transfer</h4>
            <p class="text-secondary">This permanently deletes the transfer and affects historical balances.</p></div>
          <form method="post" action={'/transfers/'+id} data-turbo-frame="_top">
            <input type="hidden" name="_method" value="delete" /><button type="submit" class="rounded-lg px-3 py-2 whitespace-nowrap text-red-500 text-sm font-medium border border-secondary">Delete</button>
          </form>
        </div></div>
      </details>
    </div>
  </Dialog>,200,{frame:'drawer'})
})

transferRoutes.post('/transfers', async (c) => {
  await saveTransfer(c.env.DB,await form(c))
  return redirect(c,'/transactions','Transfer created')
})
async function updateTransfer(c: Context<Environment>, id: string, data: Record<string,string|string[]>) {
  const transfer=await first<{source:string}>(c.env.DB,'SELECT source FROM transfers WHERE id=?',id)
  if(!transfer) return c.notFound()
  const category=typeof data['transfer[category_id]']==='string' ? data['transfer[category_id]'] : undefined
  const notes=typeof data['transfer[notes]']==='string' ? data['transfer[notes]'] : undefined
  const statements=[]
  if(category!==undefined) statements.push(sql(c.env.DB, "UPDATE entries SET category_id=?,category_locked=1 WHERE transfer_id=? AND amount_key>'10000000000000000000'", category===''?null:category,id))
  if(notes!==undefined) statements.push(sql(c.env.DB,'UPDATE transfers SET notes=? WHERE id=?',notes,id))
  if(statements.length) await c.env.DB.batch([...statements,touchLedger(c.env.DB)])
  return redirect(c,'/transactions','Transfer updated')
}
async function deleteTransfer(c: Context<Environment>, id: string) {
  await unmatchTransfer(c.env.DB,id)
  return redirect(c,'/transactions','Transfer deleted')
}
transferRoutes.on(['PUT','PATCH','POST'], '/transfers/:id', async (c) => {
  const id=c.req.param('id'), data=await form(c)
  if(data._method==='delete') return deleteTransfer(c,id)
  return updateTransfer(c,id,data)
})
transferRoutes.delete('/transfers/:id', async (c) => {
  return deleteTransfer(c,c.req.param('id'))
})
