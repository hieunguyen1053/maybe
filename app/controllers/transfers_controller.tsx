import { Hono } from 'hono'
import { Dialog } from '../components/DS/buttonish'
import { familyToday, InputError, rows } from '../models/application_record'
import { familyAccounts, saveTransfer, transactionDetail, type Account, type Category } from '../models/ledger'
import { changeTransferAccounts, findTransfer, removeTransferLink, transferAccountChoices, updateTransferDetails, type Transfer } from '../models/transfer'
import { TransferForm, type TransferDraft } from '../views/transfers/_form'
import { TransferAccountsForm, type TransferAccountDraft } from '../views/transfers/change_accounts'
import { TransferDrawer, transferErrorId } from '../views/transfers/show'
import { TransferUpdate } from '../views/transfers/update'
import { Notice } from '../views/layouts/application'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'
import { redirectToTransactionCalendar } from './transactions/calendar_navigation'
import type { Environment } from '../../config/worker_types'

export const transferRoutes = new Hono<Environment>()
const streamType = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type': streamType + '; charset=UTF-8', Vary: 'Accept' }

async function transferModal(c: AppContext, draft?: TransferDraft, error?: string) {
  const db = c.env.DB
  const [accounts, today] = await Promise.all([
    familyAccounts(db),familyToday(db),
  ])
  const modal = <Dialog title="New transfer"><TransferForm accounts={accounts} today={today} draft={draft} error={error} /></Dialog>
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(streamType)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>, 422, streamHeaders)
  }
  return render(c, 'New transfer', modal, error ? 422 : 200, { frame:'modal' })
}

async function transferDrawer(c:AppContext,transfer:Transfer,error?:string,draft?:{notes?:string;category?:string}) {
  const categories = transfer.inflow.account_type==='loan' ? await rows<Category>(c.env.DB,
    `SELECT * FROM categories WHERE classification='expense' AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      ORDER BY name COLLATE NOCASE,id`) : []
  return render(c,'Transfer',<TransferDrawer {...transfer} categories={categories} locale={c.get('user').family_locale}
    error={error} draft={draft} />,error?422:200,{frame:'drawer'})
}

transferRoutes.get('/transfers/new',(c)=>transferModal(c))
transferRoutes.get('/transfers/:id',async(c)=>transferDrawer(c,await findTransfer(c.env.DB,c.req.param('id'))))

async function transferAccountsModal(c: AppContext, transfer: Transfer | undefined, error?: InputError, draft?: TransferAccountDraft) {
  const db = c.env.DB
  const [fromAccounts,toAccounts] = transfer ? await Promise.all([
    transferAccountChoices(db,transfer.outflow), transferAccountChoices(db,transfer.inflow),
  ]) : [[],[]]
  const modal = <Dialog title="Change accounts"><div class="space-y-4">
    <Notice message={error?.message} error />
    {transfer && <TransferAccountsForm transfer={transfer} fromAccounts={fromAccounts} toAccounts={toAccounts} draft={draft} />}
  </div></Dialog>
  const status = error?.status === 409 ? 409 : error ? 422 : 200
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(streamType)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>,status,streamHeaders)
  }
  return render(c,'Change accounts',modal,status,{frame:'modal'})
}

transferRoutes.get('/transfers/:id/accounts/edit',async(c)=>
  transferAccountsModal(c,await findTransfer(c.env.DB,c.req.param('id'))))

transferRoutes.post('/transfers/:id/accounts',async(c)=>{
  const db = c.env.DB
  const id = c.req.param('id')
  const data = await form(c)
  const transfer = await findTransfer(db,id)
  const from = data['transfer[from_account_id]']
  const to = data['transfer[to_account_id]']
  try {
    const changed = await changeTransferAccounts(db,transfer,{
      from,to,currentFrom:data['transfer[current_from_account_id]'],currentTo:data['transfer[current_to_account_id]'],
    })
    const message = changed ? 'Transfer accounts updated' : undefined
    const previous = backPath(c,'/transactions')
    const path = previous.split('?')[0]
    const destination = path === '/transactions' || path === `/transfers/${id}` || /^\/accounts\/[^/]+$/.test(path)
      ? previous : '/transactions'
    return redirectToTransactionCalendar(c,message) ?? redirect(c,destination,message)
  } catch (error) {
    if (!(error instanceof InputError) || ![409,422].includes(error.status) || c.req.header('Accept')?.includes('application/json')) throw error
    if (error.status === 409) {
      const current = await findTransfer(db,id).catch((lookupError:unknown)=>{
        if (lookupError instanceof InputError && lookupError.status === 404) return undefined
        throw lookupError
      })
      return transferAccountsModal(c,current,current ? error : new InputError('This transfer is no longer available.',409))
    }
    return transferAccountsModal(c,transfer,error,{from:typeof from === 'string' ? from : undefined,to:typeof to === 'string' ? to : undefined})
  }
})

transferRoutes.post('/transfers', async (c) => {
  const data = await form(c)
  function field(name: keyof TransferDraft) {
    const value = data[`transfer[${name}]`] ?? data[name]
    return typeof value === 'string' ? value : undefined
  }
  const draft: TransferDraft = {
    from_account_id:field('from_account_id'), to_account_id:field('to_account_id'), date:field('date'), amount:field('amount'),
  }
  try {
    await saveTransfer(c.env.DB,draft,undefined,c.env.JOBS)
  } catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return transferModal(c, draft, error.message)
  }

  const destination = backPath(c, '/transactions')
  if (c.req.header('Accept')?.includes(streamType)) {
    return c.html(<turbo-stream action="redirect" target={noticePath(destination, 'Transfer created')}><template></template></turbo-stream>, 200, streamHeaders)
  }
  return redirect(c, destination, 'Transfer created')
})

type TransferFormData = Record<string,string|string[]>

function transferUpdateParams(c:AppContext,data:TransferFormData) {
  const query = new URL(c.req.url).searchParams
  // Rails merges request and query parameters at the top level.
  const queryTransfer = [...query.keys()].some((key)=>key==='transfer'||key.startsWith('transfer['))
  function field(key:string) {
    const name = `transfer[${key}]`
    const value = queryTransfer?query.getAll(name).at(-1):data[name]
    if (Array.isArray(value)) throw new InputError('Invalid transfer details.')
    return value
  }
  return {status:field('status'),notes:field('notes'),category:field('category_id')}
}

function transferReturnPath(c:AppContext,id:string) {
  const destination = backPath(c,'/transactions')
  return destination.split('?')[0]===`/transfers/${id}`?'/transactions':destination
}

async function updateTransfer(c:AppContext,transfer:Transfer,data:TransferFormData) {
  const db = c.env.DB
  const destination = transferReturnPath(c,transfer.id)
  const stream = c.req.header('Accept')?.includes(streamType)
  let input:ReturnType<typeof transferUpdateParams>|undefined
  try {
    input = transferUpdateParams(c,data)
    if (input.status==='rejected') await removeTransferLink(db,transfer,true)
    else await updateTransferDetails(db,transfer,input)
  } catch (error) {
    if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
    if (stream) return c.html(<turbo-stream action="update" target={transferErrorId(transfer.id)}><template>
      <Notice message={error.message} error />
    </template></turbo-stream>,422,streamHeaders)
    return transferDrawer(c,transfer,error.message,input)
  }

  const message = 'Transfer updated'
  const calendar = redirectToTransactionCalendar(c,message)
  if (calendar) return calendar
  if (stream) {
    const entries = await Promise.all([transfer.inflow.id,transfer.outflow.id].map((id)=>transactionDetail(db,id)))
    const accountActivity = /^\/accounts\/[^/]+$/.test(destination.split('?')[0])
    return c.html(<TransferUpdate id={transfer.id} entries={entries} accountActivity={accountActivity} />,200,streamHeaders)
  }
  return redirect(c,destination,message)
}

async function destroyTransfer(c:AppContext,transfer:Transfer) {
  await removeTransferLink(c.env.DB,transfer,false)
  const message = 'Transfer removed'
  return redirectToTransactionCalendar(c,message) ?? redirect(c,transferReturnPath(c,transfer.id),message)
}

transferRoutes.on(['PUT','PATCH','POST'],'/transfers/:id',async(c)=>{
  const transfer = await findTransfer(c.env.DB,c.req.param('id'))
  const data = c.req.raw.body?await form(c):{}
  return data._method==='delete'?destroyTransfer(c,transfer):updateTransfer(c,transfer,data)
})

transferRoutes.delete('/transfers/:id',async(c)=>destroyTransfer(c,await findTransfer(c.env.DB,c.req.param('id'))))
