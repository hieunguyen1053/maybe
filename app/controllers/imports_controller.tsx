import { Hono } from 'hono'
import { first, InputError, pageParams, rows, sql } from '../models/application_record'
import { form, jsonObject, redirect, render } from './application_controller'
import {
  appendDraft, createDraft, draftRows, fieldsByKind, getImport, importKinds, mandatory, importMapKey, importValues, templateForKind,
  revertImport, setDraftRow, submitImport, type ImportRow,
} from '../jobs/application_job'
import { allAccounts } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Empty, Field, Heading, Notice, Panel, PostButton, Select, accountOptions } from '../views/layouts/application'
import { Buttonish } from '../components/DS/buttonish'

export const importRoutes = new Hono<Environment>()

const importStatuses = { draft: 'Pending', processing: 'Importing', complete: 'Complete', reverting: 'Reverting', failed: 'Failed' }
const labels: Record<string, string> = {
  name: 'Name', date: 'Date', amount: 'Amount', account: 'Account', currency: 'Currency',
  nature: 'Amount type', notes: 'Notes', category: 'Category', tags: 'Tags', merchant: 'Merchant', ticker: 'Ticker',
  exchange_operating_mic: 'Exchange', qty: 'Quantity', quantity: 'Quantity', price: 'Price', side: 'Side',
  entity_type: 'Entity type', from_currency: 'From currency', to_currency: 'To currency', rate: 'Rate',
}
const aliases: Record<string, string[]> = {
  name: ['name', 'description', 'original description', 'tên', 'mô tả'],
  date: ['date', 'transaction date', 'ngày'],
  amount: ['amount', 'transaction amount', 'số tiền'],
  nature: ['nature', 'transaction type', 'loại thu/chi'],
  account: ['account', 'account name', 'account_name', 'account holder', 'tài khoản'],
  opening_balance: ['opening_balance', 'balance', 'số dư đầu kỳ'],
  ticker: ['ticker', 'symbol', 'mã chứng khoán'],
  qty: ['quantity', 'qty', 'shares', 'số lượng'],
  exchange_operating_mic: ['exchange_operating_mic','exchange','mic'],
  entity_type: ['entity_type','account type','type','transaction type'],
}
function mappingValue(headers: string[], field: string) {
  const names = aliases[field] ?? [field, labels[field]?.toLowerCase()]
  const index = headers.findIndex((label) => names.includes(label.toLowerCase().trim().replace(/\*$/,'')))
  return index < 0 ? '' : String(index)
}

importRoutes.get('/imports', async (c) => {
  const records = await rows<ImportRow>(c.env.DB, 'SELECT * FROM imports ORDER BY created_at DESC LIMIT 50')
  return render(c, 'Imports', <>
    <header class="flex justify-between items-center text-primary font-medium"><h1 class="text-xl">Imports</h1>
      <Buttonish href="/imports/new" icon="plus" frame="modal">Import</Buttonish></header>
    {records.length ? <ul class="bg-container shadow-border-xs rounded-xl divide-y divide-tertiary px-4">{records.map((record) =>
      <li class="flex flex-wrap justify-between gap-2 py-3 text-sm"><div><a class="link" href={`/imports/${record.id}`}>{record.filename}</a>
        <p class="mt-1 text-xs text-secondary">{importKinds[record.kind]} · {record.row_count} rows</p></div><span>{importStatuses[record.status]}</span></li>
    )}</ul> : <Panel><Empty>No imports yet.</Empty></Panel>}
  </>)
})
importRoutes.get('/imports/sample/:kind', (c) => {
  const kind = c.req.param('kind')
  if (!Object.hasOwn(importKinds, kind)) return c.notFound()
  return c.text(templateForKind[kind as keyof typeof importKinds] ?? fieldsByKind[kind as keyof typeof importKinds].join(',') + '\r\n', 200, {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${kind}.csv"`,
  })
})
importRoutes.post('/imports/drafts', async (c) => {
  const id = await createDraft(c.env.DB, c.get('user').id, await jsonObject(c))
  return c.json({ id }, 201)
})
importRoutes.post('/imports/:id/rows', async (c) => {
  await appendDraft(c.env.DB, c.req.param('id'), await jsonObject(c))
  return c.json({ ok: true })
})
importRoutes.on(['PATCH','PUT','POST'], '/imports/:id/rows/:position', async (c) => {
  await setDraftRow(c.env.DB, c.req.param('id'), Number(c.req.param('position')), await form(c))
  return redirect(c, '/imports/' + c.req.param('id') + '/clean')
})
importRoutes.get('/imports/:id/status', async (c) => {
  const record = await getImport(c.env.DB, c.req.param('id'))
  return c.json({ active: ['processing', 'reverting'].includes(record.status) })
})
importRoutes.get('/imports/:id', async (c) => {
  const { page } = pageParams(c.req.query())
  const id = c.req.param('id')
  const record = await getImport(c.env.DB, id)
  if (record.status === 'draft') {
    const mapping = JSON.parse(record.mapping) as Record<string,unknown>
    const configured = mandatory[record.kind].every((field)=>typeof mapping[field] === 'number')
    return redirect(c, `/imports/${id}/${configured ? 'confirm' : 'configuration'}`)
  }
  const [lines, accounts, importData,preferences] = await Promise.all([
    draftRows(c.env.DB, id, page), allAccounts(c.env.DB), importValues(c.env.DB,record),
    first<{date_format:string}>(c.env.DB,'SELECT date_format FROM family_preferences WHERE id=1'),
  ])
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string, any>
  const inProgress = ['processing', 'reverting'].includes(record.status)
  const editable = record.status === 'failed'
  const path = '/imports/' + id
  return render(c, record.filename, <>
    <Heading title={record.filename} description={importKinds[record.kind] + ' · ' + record.row_count + ' rows'}>
      <a class="button-secondary" href="/imports">Back to Imports</a>
    </Heading>
    <Panel>
      <div class="flex flex-wrap items-center gap-3"><h2>{importStatuses[record.status]}</h2>
        {inProgress && <span data-controller="refresh-page" data-refresh-page-url-value={path + '/status'}
          class="text-sm text-secondary">{record.processed} / {record.row_count} rows</span>}
        {record.status === 'complete' && <PostButton action={path + '/revert'} danger>Revert</PostButton>}
        {record.status === 'failed' && <PostButton action={path + '/edit'}>Reopen draft</PostButton>}
        </div>
      {record.error && <div class="mt-3"><Notice message={record.error} error /></div>}
    </Panel>
    {editable && record.row_count > 0 && <Panel title="Map columns">
      <form method="post" action={path + '/publish'} class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {record.kind === 'accounts' ? <>
          <Select name="map_entity_type" label="Account type" required selected={String(mapping.entity_type ?? mappingValue(headers,'entity_type'))}
            options={headers.map((label,index)=>({value:String(index),label}))} />
          <input type="hidden" name="map_name" value={String(mapping.name ?? mappingValue(headers,'name'))} />
          <input type="hidden" name="map_amount" value={String(mapping.amount ?? mappingValue(headers,'amount'))} />
          <Select name="map_currency" label="Currency" placeholder="Family currency" selected={String(mapping.currency ?? mappingValue(headers,'currency'))}
            options={headers.map((label,index)=>({value:String(index),label}))} />
        </> : fieldsByKind[record.kind].map((field) =>
          <Select name={'map_' + field} label={labels[field] ?? field} placeholder="Skip"
            required={mandatory[record.kind].includes(field)} selected={field in mapping ? String(mapping[field]) : mappingValue(headers, field)}
            options={headers.map((label, index) => ({ value: String(index), label }))} />)}
        {['transactions', 'trades', 'mint'].includes(record.kind) && <Select name="account_id" label="Use one account"
          placeholder="Use the account column" options={accountOptions(accounts)} selected={record.account_id} />}
        {record.kind !== 'accounts' && <Select name="date_format" label="Date format" selected={String(mapping.__configuration?.dateFormat ?? mapping.__date_format ?? preferences?.date_format ?? '%m-%d-%Y')}
            options={[
              ['%m-%d-%Y','MM-DD-YYYY'],['%d.%m.%Y','DD.MM.YYYY'],['%d-%m-%Y','DD-MM-YYYY'],['%Y-%m-%d','YYYY-MM-DD'],
              ['%d/%m/%Y','DD/MM/YYYY'],['%Y/%m/%d','YYYY/MM/DD'],['%m/%d/%Y','MM/DD/YYYY'],['%e/%m/%Y','D/MM/YYYY'],['%Y.%m.%d','YYYY.MM.DD'],
            ].map(([value,label])=>({value,label}))} />}
        {record.kind !== 'accounts' && <Select name="number_format" label="Number format" selected={String(mapping.__configuration?.numberFormat ?? mapping.__number_format ?? '1,234.56')}
            options={['1,234.56','1.234,56','1 234,56','1,234'].map((value)=>({value,label:value}))} />}
        {record.kind === 'transactions' && <>
          <Select name="amount_type_strategy" label="Amount type strategy" selected={String(mapping.__configuration?.amountTypeStrategy ?? mapping.__amount_type_strategy ?? 'signed_amount')}
            options={[{value:'signed_amount',label:'Signed amount'},{value:'custom_column',label:'Custom column'}]} />
          <Select name="signage_convention" label="Amount type" selected={String(mapping.__configuration?.signageConvention ?? mapping.__signage_convention ?? 'inflows_positive')}
            options={[{value:'inflows_positive',label:'Incomes are positive'},{value:'inflows_negative',label:'Incomes are negative'}]} />
          {mapping.entity_type !== undefined && <Select name="amount_type_inflow_value" label="Income value" selected={String(mapping.__configuration?.amountTypeInflowValue ?? mapping.__amount_type_inflow_value ?? importData.values.entity_type?.[0])}
            options={(importData.values.entity_type ?? []).map((value)=>({value,label:value}))} />}
        </>}
        {record.kind === 'mint' && <Select name="signage_convention" label="Amount type" selected={String(mapping.__configuration?.signageConvention ?? mapping.__signage_convention ?? 'inflows_positive')}
          options={[{value:'inflows_positive',label:'Incomes are positive'},{value:'inflows_negative',label:'Incomes are negative'}]} />}
        {record.kind === 'trades' && <Select name="signage_convention" label="Quantity sign convention" selected={String(mapping.__configuration?.signageConvention ?? mapping.__signage_convention ?? 'inflows_positive')}
          options={[{value:'inflows_positive',label:'Buys are positive qty'},{value:'inflows_negative',label:'Buys are negative qty'}]} />}
        {(record.kind === 'accounts' ? ['entity_type'] : ['category','tags',...(!record.account_id && ['transactions','mint','trades'].includes(record.kind) ? ['account'] : [])]).map((field) => {
          const values=importData.values[field] ?? []
          if(!values.length) return null
          return <fieldset class="sm:col-span-2 rounded-lg border border-secondary p-3"><legend class="text-sm font-medium">{labels[field]} mapping</legend>
            <div class="grid gap-2 sm:grid-cols-2">{values.map((value) => {
              const existing = field==='category' ? importData.categories.find((item)=>item.name.toLowerCase()===value.toLowerCase()) :
                field==='tags' ? importData.tags.find((item)=>item.name.toLowerCase()===value.toLowerCase()) :
                field==='account' ? accounts.find((item)=>item.name.toLowerCase()===value.toLowerCase()) : undefined
              const guesses:Record<string,string>={checking:'depository',savings:'depository','credit card':'credit_card',investment:'investment',property:'property',vehicle:'vehicle',crypto:'crypto',loan:'loan'}
              const defaultChoice = existing?.id ?? (field==='entity_type' ? guesses[value.toLowerCase()] ?? '' : '__new__')
              const resourceOptions = field==='category' ? [{value:'__new__',label:'Add as new category'},...importData.categories.map((item)=>({value:item.id,label:item.name}))] :
                field==='tags' ? [{value:'__new__',label:'Add as new tag'},...importData.tags.map((item)=>({value:item.id,label:item.name}))] :
                field==='account' ? [{value:'__new__',label:'Add as new account'},...accounts.map((item)=>({value:item.id,label:item.name}))] :
                [{value:'depository',label:'Cash'},{value:'investment',label:'Investment'},{value:'property',label:'Property'},{value:'vehicle',label:'Vehicle'},
                 {value:'crypto',label:'Crypto'},{value:'other_asset',label:'Other asset'},{value:'credit_card',label:'Credit card'},{value:'loan',label:'Loan'},
                 {value:'other_liability',label:'Other liability'}]
              const encoded = importMapKey(field,value).slice(('resource_'+field+'_').length)
              return <Select name={importMapKey(field,value)} label={value} selected={String(mapping.__resources?.[field]?.[encoded] ?? defaultChoice)} options={resourceOptions} />
            })}</div></fieldset>
        })}
        <div class="self-end"><button class="button">Import data</button></div>
      </form>
    </Panel>}
    {lines.length > 0 && <Panel title="Preview"><div class="overflow-auto"><table class="table">
      <thead><tr><th>Row</th>{headers.map((label) => <th>{label}</th>)}</tr></thead>
      <tbody>{lines.map((line) => {
        const cells = JSON.parse(line.cells) as string[]
        return <tr><td>{line.position}</td>{cells.map((cell) => <td>{cell}</td>)}</tr>
      })}</tbody>
    </table></div><div class="mt-4 flex gap-3">
      {page > 1 && <a class="link" href={path + '?page=' + (page - 1)}>Previous</a>}
      {page * 20 < record.row_count && <a class="link" href={path + '?page=' + (page + 1)}>Next</a>}
    </div></Panel>}
  </>)
})
importRoutes.post('/imports/:id/publish', async (c) => {
  await submitImport(c.env, c.req.param('id'), await form(c))
  return redirect(c, '/imports/' + c.req.param('id'))
})
importRoutes.on(['PUT','POST'], '/imports/:id/revert', async (c) => {
  await revertImport(c.env, c.req.param('id'))
  return redirect(c, '/imports/' + c.req.param('id'))
})
importRoutes.post('/imports/:id/edit', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  await db.batch([
    sql(db, "DELETE FROM entries WHERE import_id=? AND EXISTS(SELECT id FROM imports WHERE id=? AND status='failed')", id, id),
    sql(db, "DELETE FROM accounts WHERE import_id=? AND EXISTS(SELECT id FROM imports WHERE id=? AND status='failed')", id, id),
    sql(db, "DELETE FROM import_rates WHERE import_id=? AND EXISTS(SELECT id FROM imports WHERE id=? AND status='failed')", id, id),
    sql(db, "DELETE FROM import_prices WHERE import_id=? AND EXISTS(SELECT id FROM imports WHERE id=? AND status='failed')", id, id),
    sql(db, "UPDATE imports SET status='draft',processed=0,error=NULL WHERE id=? AND status='failed'", id),
  ])
  return redirect(c, '/imports/' + id)
})
importRoutes.on(['DELETE','POST'], '/imports/:id/delete', async (c) => {
  await sql(c.env.DB, "DELETE FROM imports WHERE id=? AND status='draft'", c.req.param('id')).run()
  return redirect(c, '/imports')
})

