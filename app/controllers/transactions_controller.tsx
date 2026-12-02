import { Hono, type Context } from 'hono'
import { Dialog, TurboFrame } from '../components/DS/buttonish'
import { autoMatchTransfer } from '../models/transfer/matcher'
import { getEntry } from '../models/ledger'
import { TransactionsIndex } from '../views/transactions/index'
import { TransactionCalendarDayPanel } from '../views/transactions/_calendar'
import { NewTransaction } from '../views/transactions/new'
import { familyToday, familyTimeZone, first, InputError, minimumEntryDate, sql } from '../models/application_record'
import { backPath, form, redirect, render, type AppContext } from './application_controller'
import { assignedMerchants, bulkTransactions, changeTransactionAccount, choices, deleteEntry, queryEntries, saveTransaction,
  transactionAccountChoices, transactionAccountEntry, transactionDetail, type Merchant, type Tag } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { flowMoney, Panel } from '../views/layouts/application'
import { TransactionAccountModal, TransactionShow } from '../views/transactions/show'
import { entryUrl } from '../views/transactions/_table'
import { hasCategoryRule } from '../models/rule'
import { transactionCalendar } from '../models/transaction/calendar'
import { transactionPageFromParams, transactionPageParams, type TransactionPage } from '../models/transaction/search_params'
import { redirectToTransactionCalendar } from './transactions/calendar_navigation'

export const transactionRoutes = new Hono<Environment>()

async function storeTransactionPage(c: Context<Environment>, page: TransactionPage) {
  await sql(c.env.DB, `UPDATE sessions SET settings=json_set(settings,'$.prev_transaction_page_params',json(?)) WHERE digest=?`,
    JSON.stringify(page), c.get('sessionDigest')).run()
}

async function categoryRulePrompt(c:Context<Environment>,entryId:string,previousCategory:string|null,nextCategory:string|null) {
  if(!nextCategory || nextCategory===previousCategory) return null
  const user=c.get('user')
  const dismissed=user.rule_prompt_dismissed_at ? Date.parse(user.rule_prompt_dismissed_at) : 0
  if(user.rule_prompts_disabled || (dismissed && Date.now()-dismissed<86_400_000) || await hasCategoryRule(c.env.DB,nextCategory)) return null
  const entry=await getEntry(c.env.DB,entryId)
  if(entry.kind!=='transaction') return null
  const category=await first<{name:string}>(c.env.DB,'SELECT name FROM categories WHERE id=?',nextCategory)
  if(!category) return null
  const query=new URLSearchParams({notice:`Updated to ${category.name}`,cta_category_id:nextCategory,cta_category_name:category.name})
  return c.redirect(`/transactions/${entryId}?${query.toString()}`,303)
}

transactionRoutes.get('/transactions', async (c) => {
  const params = new URL(c.req.url).searchParams
  if (!params.size) {
    const stored = await first<{ transaction_page: string | null }>(c.env.DB,
      `SELECT json_extract(settings,'$.prev_transaction_page_params') AS transaction_page FROM sessions WHERE digest=?`, c.get('sessionDigest'))
    const previous = stored?.transaction_page ? JSON.parse(stored.transaction_page) as TransactionPage : undefined
    if (previous && (Object.keys(previous.q).length || previous.page || previous.per_page)) {
      const restored = transactionPageParams({ ...previous, page:previous.page ?? '1', per_page:previous.per_page ?? '50' })
      return redirect(c, `/transactions?${restored}`)
    }
  }
  const page = transactionPageFromParams(params)
  const calendar = page.calendar ? transactionCalendar(page.calendar, await familyToday(c.env.DB)) : undefined
  if (calendar) page.calendar = { month: calendar.month, day: calendar.day }
  else await storeTransactionPage(c, page)
  const query: Record<string, string> = {}
  if (page.page) query.page = String(Number.parseInt(page.page, 10))
  if (!calendar && page.per_page) query.per_page = String(Number.parseInt(page.per_page, 10))
  const arrays: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(page.q)) {
    if (Array.isArray(value)) arrays[key] = value
    else query[key] = value
  }
  const [results, options, merchants] = await Promise.all([
    queryEntries(c.env.DB, query, arrays, false, { web:true, defaultPerPage:20, lastPageOnOverflow:true, calendar }),
    choices(c.env.DB), assignedMerchants(c.env.DB),
  ])
  const rightPanel = calendar && <TransactionCalendarDayPanel day={calendar.day} state={page} results={results} />
  return render(c, 'Transactions', <TransactionsIndex results={results} choices={{ ...options, merchants }} state={page} calendar={calendar} />, 200, { rightPanel })
})
transactionRoutes.get('/transactions/new', async (c) => {
  const [options,todayDate,timeZone,family] = await Promise.all([
    choices(c.env.DB),familyToday(c.env.DB),familyTimeZone(c.env.DB),first<{currency:string}>(c.env.DB,'SELECT currency FROM family_preferences WHERE id=1'),
  ])
  const nature = c.req.query('nature') === 'inflow' ? 'inflow' : 'outflow'
  const selectedAccount=options.accounts.find((item)=>item.id===c.req.query('account_id'))
  return render(c, 'New transaction', <NewTransaction {...options} account={c.req.query('account_id')} nature={nature}
    todayDate={todayDate} minimumDate={minimumEntryDate(timeZone)} defaultCurrency={selectedAccount?.currency??family?.currency??'VND'} />, 200, { frame: 'modal' })
})
transactionRoutes.post('/transactions', async (c) => {
  const data = await form(c)
  const original = Object.hasOwn(data, 'entry[name]')
  if (!original) {
    const id = await saveTransaction(c.env.DB, { ...data, excluded: data.excluded === '1' })
    await autoMatchTransfer(c.env.DB,id)
    const prompt=await categoryRulePrompt(c,id,null,typeof data.category_id==='string'?data.category_id:null)
    if(prompt) return prompt
    return redirect(c, `/transactions/${id}`)
  }
  const fields = ['account_id','name','date','amount','nature','notes','currency']
  const entry: Record<string, string | string[] | undefined> = Object.fromEntries(fields.map((field) => [field, data[`entry[${field}]`]]))
  entry.category_id = data['entry[entryable_attributes][category_id]']
  entry.transaction_kind=data['entry[entryable_attributes][kind]']
  const tags = data['entry[entryable_attributes][tag_ids][]']
  entry.tag_ids = Array.isArray(tags) ? tags.filter(Boolean) : tags || undefined
  try {
    const id = await saveTransaction(c.env.DB, entry)
    await autoMatchTransfer(c.env.DB,id)
    const prompt=await categoryRulePrompt(c,id,null,typeof entry.category_id==='string'?entry.category_id:null)
    if(prompt) return prompt
  } catch (error) {
    if (!(error instanceof InputError)) throw error
    const [options,todayDate,timeZone,family] = await Promise.all([
      choices(c.env.DB),familyToday(c.env.DB),familyTimeZone(c.env.DB),first<{currency:string}>(c.env.DB,'SELECT currency FROM family_preferences WHERE id=1'),
    ])
    const selectedAccount=options.accounts.find((item)=>item.id===entry.account_id)
    return render(c, 'New transaction', <NewTransaction {...options} nature={entry.nature === 'inflow' ? 'inflow' : 'outflow'} input={entry}
      todayDate={todayDate} minimumDate={minimumEntryDate(timeZone)} defaultCurrency={selectedAccount?.currency??family?.currency??'VND'} error={error.message} />,
      422, { frame: 'modal' })
  }
  const previous = c.req.header('referer')
  const url = previous ? new URL(previous) : null
  const destination = url?.origin === new URL(c.req.url).origin && (url.pathname === '/transactions' || url.pathname.startsWith('/accounts/'))
    ? url.pathname + url.search : '/accounts/' + entry.account_id
  return redirect(c, destination, 'Transaction created')
})
transactionRoutes.post('/transactions/bulk', async (c) => {
  await bulkTransactions(c.env.DB, await form(c))
  return redirect(c, '/transactions', 'Transaction updated')
})
transactionRoutes.on(['DELETE', 'POST'], '/transactions/clear_filter', async (c) => {
  if (c.req.method === 'POST' && (await form(c))._method !== 'delete') return c.notFound()
  const params = new URL(c.req.url).searchParams
  const key = params.get('param_key')
  const value = params.get('param_value')
  const page = transactionPageFromParams(params)
  if (key && Object.hasOwn(page.q, key)) {
    const current = page.q[key]
    const retained = Array.isArray(current) ? current.filter((item) => item !== value) : []
    if (retained.length) page.q[key] = retained
    else delete page.q[key]
  }
  if (!page.q.amount) delete page.q.amount_operator
  if (page.calendar) delete page.page
  else await storeTransactionPage(c, page)
  const target = transactionPageParams(page)
  if (!Object.keys(page.q).length) target.set('filter_cleared', '1')
  return redirect(c, `/transactions?${target}`)
})
transactionRoutes.on(['PATCH','PUT','POST'],'/transactions/:id/category',async(c)=>{
  const id=c.req.param('id')
  const data=await form(c)
  const nestedId=data['entry[entryable_attributes][id]']
  if(typeof nestedId==='string'&&nestedId!==id) throw new InputError('Transaction not found.',404)
  const previous=await getEntry(c.env.DB,id)
  if(previous.kind!=='transaction') throw new InputError('Transaction not found.',404)
  const categoryKey='entry[entryable_attributes][category_id]'
  const category=Object.hasOwn(data,categoryKey)?data[categoryKey]:data.category_id
  const excluded=Object.hasOwn(data,'entry[excluded]')?data['entry[excluded]']:data.excluded
  const saved=await saveTransaction(c.env.DB,{
    ...(category!==undefined?{category_id:category}:{}),
    ...(excluded!==undefined?{excluded:excluded==='1'||excluded==='true'}:{}),
  },id)
  const prompt=await categoryRulePrompt(c,saved,previous.category_id,typeof category==='string'&&category?category:null)
  if(prompt) return prompt
  return redirectToTransactionCalendar(c, 'Category updated') ?? redirect(c,`/transactions/${id}`,'Category updated')
})

async function showAccountChange(c: AppContext, id: string, error?: InputError) {
  const db = c.env.DB
  const entry = await transactionAccountEntry(db, id)
  const linked = entry.kind !== 'transaction' || entry.transfer_id !== null
  const accounts = linked ? [] : await transactionAccountChoices(db, entry)
  const modal = <TransactionAccountModal entry={entry} accounts={accounts}
    error={linked ? 'Remove the transfer before changing its account.' : error?.message} />
  const status = linked || error?.status === 409 ? 409 : error ? 422 : 200
  const stream = 'text/vnd.turbo-stream.html'
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>, status,
      { 'Content-Type': `${stream}; charset=UTF-8`, Vary: 'Accept, Turbo-Frame' })
  }
  return render(c, 'Change account', modal, status, { frame: 'modal' })
}

transactionRoutes.get('/transactions/:id/account/edit', (c) => showAccountChange(c, c.req.param('id')))
transactionRoutes.post('/transactions/:id/account', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const data = await form(c)
  const entry = await transactionAccountEntry(db, id)
  try {
    const account = await changeTransactionAccount(db, entry, data.current_account_id, data.account_id)
    const fallback = `/accounts/${account.id}`
    const previous = backPath(c, fallback)
    const path = previous.split('?')[0]
    const destination = path === '/transactions' || path === `/transactions/${id}` || /^\/accounts\/[^/]+$/.test(path)
      ? previous : fallback
    return redirect(c, destination, `Transaction moved to ${account.name}`)
  } catch (error) {
    if (!(error instanceof InputError) || ![409, 422].includes(error.status) || c.req.header('Accept')?.includes('application/json')) throw error
    return showAccountChange(c, id, error)
  }
})

transactionRoutes.get('/transactions/:id', async (c) => {
  const [data, options, todayDate] = await Promise.all([transactionDetail(c.env.DB, c.req.param('id')), choices(c.env.DB),familyToday(c.env.DB)])
  if (data.transfer_id || data.kind !== 'transaction') return redirect(c, entryUrl(data))
  const currentMerchant=data.merchant_id&&!options.merchants.some((merchant)=>merchant.id===data.merchant_id)
    ? await first<Merchant>(c.env.DB,'SELECT * FROM merchants WHERE id=?',data.merchant_id)
    : undefined
  const merchantChoices=currentMerchant?[currentMerchant,...options.merchants]:options.merchants
  const tags = JSON.parse(data.tags_json) as Tag[]
  return render(c, data.name, <Dialog title={data.name} subtitle={flowMoney(data.amount, data.currency)} variant="drawer">
    <div class="space-y-4"><TurboFrame id="category_dropdown" source={`/category/dropdown?category_id=${data.category_id ?? ''}&transaction_id=${data.id}`} loading="lazy">
      <Panel><p class="text-sm text-secondary">Loading category actions…</p></Panel></TurboFrame>
      <TransactionShow entry={data} {...options} merchants={merchantChoices} selectedTags={tags.map((tag) => tag.id)} todayDate={todayDate} /></div>
  </Dialog>, 200, { frame: 'drawer' })
})
transactionRoutes.on(['PUT','PATCH','POST'], '/transactions/:id', async (c) => {
  const data = await form(c)
  if (data._method === 'delete') {
    await deleteEntry(c.env.DB, c.req.param('id'))
    return redirectToTransactionCalendar(c, 'Transaction deleted') ?? redirect(c, '/transactions', 'Transaction deleted')
  }
  const previous=await getEntry(c.env.DB,c.req.param('id'))
  const normalized:Record<string,string|string[]|undefined>={...data,
    transaction_kind:data['entry[entryable_attributes][kind]']??data.transaction_kind_default??data.transaction_kind,
    excluded:data.excluded??data.excluded_default,
    tag_ids:Object.hasOwn(data,'tag_ids')?data.tag_ids:data.tag_ids_present==='1'?[]:undefined,
  }
  const nextCategory=typeof normalized.category_id==='string'&&normalized.category_id ? normalized.category_id : null
  const id = await saveTransaction(c.env.DB, normalized, c.req.param('id'))
  await autoMatchTransfer(c.env.DB,id)
  const prompt=await categoryRulePrompt(c,id,previous.category_id,nextCategory)
  if(prompt) return prompt
  return redirectToTransactionCalendar(c, 'Transaction updated')
    ?? redirect(c, backPath(c, `/accounts/${previous.account_id}`), 'Transaction updated')
})
transactionRoutes.delete('/transactions/:id', async (c) => {
  await deleteEntry(c.env.DB, c.req.param('id'))
  return redirectToTransactionCalendar(c, 'Transaction deleted') ?? redirect(c, '/transactions', 'Transaction deleted')
})
transactionRoutes.post('/transactions/:id/delete', async (c) => {
  await deleteEntry(c.env.DB, c.req.param('id'))
  return redirectToTransactionCalendar(c) ?? redirect(c, '/transactions')
})

