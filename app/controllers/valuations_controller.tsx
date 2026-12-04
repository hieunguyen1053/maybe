import { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import { entryDate, familyToday, familyTimeZone, first, InputError, minimumEntryDate, optional, sql, today, touchLedger } from '../models/application_record'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'
import { deleteEntry, getAccount, saveValuation, type Entry } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { BalanceForm, type ValuationDraft } from '../views/valuations/_balance_form'
import { ConfirmationContents } from '../views/valuations/_confirmation_contents'
import { ValuationDrawer } from '../views/valuations/show'
import { ValuationHeader } from '../views/valuations/_header'
import { ValuationRow } from '../views/valuations/_valuation'
import { Money, decimal } from '../../lib/money'
import { accountPageId } from '../helpers/accounts_helper'

export const valuationRoutes = new Hono<Environment>()
const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type':`${stream}; charset=UTF-8`, Vary:'Accept' }

type ValuationFields = Record<string, string | string[]>

function inputValue(data: ValuationFields, key: string) {
  return data[`entry[${key}]`] ?? data[key]
}

function draftFrom(data: ValuationFields, fallback: ValuationDraft): ValuationDraft {
  const date = inputValue(data, 'date') ?? fallback.date
  const amount = inputValue(data, 'amount') ?? fallback.amount
  const notes = inputValue(data, 'notes') ?? fallback.notes
  return { date:typeof date === 'string' ? date : '', amount:typeof amount === 'string' ? amount : '', notes:typeof notes === 'string' ? notes : undefined }
}

function validationMessage(c: AppContext, error: unknown) {
  if (c.req.header('Accept')?.includes('application/json')) throw error
  if (error instanceof InputError && error.status === 422) return error.message
  throw error
}

function renderInvalidValuation(c: AppContext, title: string, content: Child, frame: 'modal' | 'drawer') {
  const requestedFrame = c.req.header('Turbo-Frame')
  if (requestedFrame !== frame && c.req.header('Accept')?.includes(stream)) {
    return c.html(<>
      {frame === 'drawer' && <turbo-stream action="update" target="modal"><template></template></turbo-stream>}
      <turbo-stream action="replace" target={frame}><template>{content}</template></turbo-stream>
    </>, 422, { ...streamHeaders,Vary:'Accept, Turbo-Frame' })
  }
  return render(c, title, content, 422, { frame })
}

function balanceModal(account: Pick<Awaited<ReturnType<typeof getAccount>>, 'id' | 'currency'>, draft: ValuationDraft,
  currentDay: string, minimum: string, entryId?: string, error?: string) {
  const title = entryId ? 'Update balance' : 'New balance'
  return <Dialog title={title}>
    <BalanceForm accountId={account.id} currency={account.currency} entryId={entryId} draft={draft} today={currentDay} minimum={minimum} error={error} />
  </Dialog>
}

async function confirmation(c: AppContext, data: ValuationFields, existing?: Entry) {
  const accountId=existing?.account_id ?? inputValue(data,'account_id')
  const [account, timeZone] = await Promise.all([getAccount(c.env.DB, accountId), familyTimeZone(c.env.DB)])
  const currentDay = today(timeZone)
  const fallback = { date:existing?.date ?? currentDay, amount:existing?.amount ?? '', notes:existing?.notes ?? undefined }
  let day: string, amount: string
  try {
    day = entryDate(inputValue(data,'date') ?? fallback.date, timeZone)
    amount = decimal(inputValue(data,'amount') ?? fallback.amount, 'Balance').toFixed()
  } catch (error) {
    const message = validationMessage(c, error)
    const draft = draftFrom(data, fallback)
    return renderInvalidValuation(c, existing ? 'Update balance' : 'New balance',
      balanceModal(account, draft, currentDay, minimumEntryDate(timeZone), existing?.id, message), 'modal')
  }
  let cash = '0'
  if (account.type === 'investment') {
    const balances = await c.env.COMPUTE.getByName('report').accountActivityBalances(account.id, [day])
    const balance = balances[day]
    if (balance) cash = new Money(amount).minus(balance.end_non_cash_balance).toFixed()
  }
  const title = existing ? 'Update balance' : 'Confirm new balance'
  const postPath=existing ? `/valuations/${existing.id}` : '/valuations'
  return render(c,title,<Dialog title={title}>
    <form method="post" action={postPath} data-turbo-frame={existing?'_top':undefined} data-controller={existing?'account-page':undefined}
      data-account-page-id-value={existing?accountPageId(account.id):undefined}
      data-action={existing?'turbo:submit-end->DS--dialog#closeOnSuccess turbo:submit-end->account-page#refresh':undefined} class="space-y-4">
      {existing ? <input type="hidden" name="_method" value="patch" /> : <input type="hidden" name="entry[account_id]" value={account.id} />}
      <input type="hidden" name="entry[date]" value={day} />
      <input type="hidden" name="entry[amount]" value={amount} />
      <ConfirmationContents account={account} day={day} amount={amount} cash={cash} updating={Boolean(existing)} locale={c.get('user').family_locale} />
      <Buttonish type="submit" classes="w-full justify-center">{existing ? 'Update' : 'Confirm'}</Buttonish>
    </form>
  </Dialog>,200,{frame:'modal'})
}

valuationRoutes.get('/valuations/new',async(c)=>{
  const [account,timeZone] = await Promise.all([getAccount(c.env.DB,c.req.query('account_id')), familyTimeZone(c.env.DB)])
  const currentDay = today(timeZone)
  return render(c,'New balance',balanceModal(account, { date:currentDay, amount:'' }, currentDay, minimumEntryDate(timeZone)),200,{frame:'modal'})
})

valuationRoutes.post('/valuations/confirm_create',async(c)=>confirmation(c,await form(c)))

async function valuationEntry(c:AppContext,id:string) {
  const entry = await first<Entry>(c.env.DB,`SELECT e.* FROM entries e JOIN accounts a ON a.id=e.account_id LEFT JOIN imports i ON i.id=e.import_id
    WHERE e.id=? AND e.kind='valuation' AND a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))`,id)
  if (!entry) throw new InputError('Valuation not found.',404)
  return entry
}

valuationRoutes.post('/valuations/:id/confirm_update',async(c)=>confirmation(c,await form(c),await valuationEntry(c,c.req.param('id'))))
valuationRoutes.post('/valuations',async(c)=>{
  const data=await form(c)
  const account = await getAccount(c.env.DB, inputValue(data,'account_id'))
  try {
    await saveValuation(c.env.DB,{account_id:account.id,date:inputValue(data,'date'),amount:inputValue(data,'amount'),notes:inputValue(data,'notes')},
      undefined,c.env.JOBS)
  } catch (error) {
    const message = validationMessage(c, error)
    const timeZone = await familyTimeZone(c.env.DB)
    const currentDay = today(timeZone)
    return renderInvalidValuation(c, 'New balance',
      balanceModal(account, draftFrom(data, { date:currentDay, amount:'' }), currentDay, minimumEntryDate(timeZone), undefined, message), 'modal')
  }
  const destination = backPath(c,`/accounts/${account.id}`)
  const message = 'Account updated'
  if (c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="redirect" target={noticePath(destination,message)}><template></template></turbo-stream>,200,streamHeaders)
  }
  return redirect(c,destination,message)
})

valuationRoutes.get('/valuations/:id', async (c) => {
  const [entry, currentDay] = await Promise.all([valuationEntry(c,c.req.param('id')),familyToday(c.env.DB)])
  return render(c, entry.name, <ValuationDrawer entry={entry} draft={{ date:entry.date, amount:entry.amount }} today={currentDay} locale={c.get('user').family_locale} />, 200, { frame:'drawer' })
})
valuationRoutes.on(['PUT','PATCH','POST'],'/valuations/:id',async(c)=>{
  const entry=await valuationEntry(c,c.req.param('id'))
  const data=await form(c)
  if (data._method==='delete') return destroyValuation(c,entry)
  const accountId=entry.account_id
  const dateValue = inputValue(data,'date')
  const amountValue = inputValue(data,'amount')
  try {
    // Rails saves notes independently, including when a later reconciliation is rejected.
    const notes = inputValue(data, 'notes')
    if (notes !== undefined && !(typeof notes === 'string' && !notes.trim())) {
      optional(notes, 'Notes', 4096)
      if (typeof notes==='string' && notes!==entry.notes) {
        await c.env.DB.batch([sql(c.env.DB,'UPDATE entries SET notes=?,updated_at=? WHERE id=?',notes,new Date().toISOString(),entry.id),
          touchLedger(c.env.DB)])
      }
    }
    const present = (value:string|string[]|undefined)=>Array.isArray(value) || Boolean(value?.trim())
    if (present(dateValue) && present(amountValue)) {
      await saveValuation(c.env.DB,{account_id:accountId,date:dateValue,amount:amountValue},entry.id,c.env.JOBS)
    }
  } catch (error) {
    const message = validationMessage(c, error)
    const draft = draftFrom(data, { date:entry.date, amount:entry.amount, notes:entry.notes ?? undefined })
    const currentDay = await familyToday(c.env.DB)
    return renderInvalidValuation(c, entry.name, <ValuationDrawer entry={entry} draft={draft} today={currentDay} error={message} locale={c.get('user').family_locale} />, 'drawer')
  }
  if (c.req.header('Accept')?.includes(stream)) {
    const updated = await valuationEntry(c,entry.id)
    return c.html(<>
      <turbo-stream action="replace" target={`header_entry_${entry.id}`}><template><ValuationHeader entry={updated} locale={c.get('user').family_locale} /></template></turbo-stream>
      <turbo-stream action="replace" target={`entry_${entry.id}`}><template><ValuationRow entry={updated} locale={c.get('user').family_locale} /></template></turbo-stream>
    </>,200,streamHeaders)
  }
  return redirect(c,backPath(c,`/accounts/${accountId}`),'Entry updated')
})
async function destroyValuation(c:AppContext,entry:Entry) {
  await deleteEntry(c.env.DB,entry.id,c.env.JOBS)
  return redirect(c,backPath(c,`/accounts/${entry.account_id}`),'Entry deleted')
}

valuationRoutes.post('/valuations/:id/delete',async(c)=>destroyValuation(c,await valuationEntry(c,c.req.param('id'))))
valuationRoutes.delete('/valuations/:id',async(c)=>destroyValuation(c,await valuationEntry(c,c.req.param('id'))))
