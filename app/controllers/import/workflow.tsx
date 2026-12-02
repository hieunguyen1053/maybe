import { Hono } from 'hono'
import Papa from 'papaparse'
import type { Environment } from '../../../config/worker_types'
import { Buttonish } from '../../components/DS/buttonish'
import { NewImport, sources } from '../../views/imports/new'
import { form, jsonObject, redirect, render } from '../application_controller'
import {
  appendDraft, configureImport, createImport, draftRows, fieldsByKind, getImport, inspectImportRows, mandatory, setImportFile, templateForKind,
} from '../../jobs/application_job'
import { allAccounts, type Category, type Tag } from '../../models/ledger'
import { importValues } from '../../jobs/application_job'
import { ConfirmMappings } from '../../views/imports/confirm_mappings'
import { first, InputError, pageParams, sql } from '../../models/application_record'
import { Field, Panel, Select, accountOptions } from '../../views/layouts/application'

export const importWorkflow = new Hono<Environment>()
importWorkflow.get('/imports/new', (c) => render(c, 'New import', <NewImport type={c.req.query('type')} />, 200, { frame: 'modal' }))
importWorkflow.post('/imports', async (c) => {
  const data = await form(c)
  const source = sources.find((candidate) => candidate.id === data['import[type]'])
  if (!source) throw new InputError('Invalid import type.')
  const id = await createImport(c.env.DB, c.get('user').id, source.kind)
  return redirect(c, `/imports/${id}/upload`)
})

const navigation = (id: string, current: string) => <nav class="flex flex-wrap gap-4 border-b border-tertiary pb-3 mb-4">
  {[['upload','Upload'], ['configuration','Configure'], ['clean','Clean'], ['confirm','Confirm']].map(([key,label]) =>
    <a class={current === key ? 'text-sm font-semibold' : 'text-sm text-secondary'} href={`/imports/${id}/${key}`}
      aria-current={current === key ? 'step' : undefined}>{label}</a>)}
</nav>

function suggestedColumn(headers: string[], field: string) {
  const aliases: Record<string,string[]> = {
    date:['date','transaction date'], amount:['amount','transaction amount','balance'], name:['name','description','original description'],
    currency:['currency'], category:['category'], tags:['tags','labels'], account:['account','account name'], notes:['notes'],
    entity_type:['entity_type','transaction type','account type','type'], ticker:['ticker','symbol'],
    exchange_operating_mic:['exchange_operating_mic','exchange','mic'], qty:['qty','quantity','shares'], price:['price'],
  }
  const names = aliases[field] ?? [field]
  const index = headers.findIndex((header)=>names.includes(header.toLowerCase().trim().replace(/\*$/,'')))
  return index < 0 ? '' : String(index)
}

importWorkflow.get('/imports/:id/upload/sample_csv', async (c) => {
  const record = await getImport(c.env.DB, c.req.param('id'))
  return c.text(templateForKind[record.kind], 200, {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${record.kind}_sample.csv"`,
  })
})
importWorkflow.get('/imports/:id/upload', async (c) => {
  const record = await getImport(c.env.DB, c.req.param('id'))
  return render(c, 'Upload CSV', <>{navigation(record.id, 'upload')}<Panel title="Upload your CSV">
    <form data-controller="csv-upload" data-action="submit->csv-upload#upload" data-import-id={record.id} class="space-y-3">
      <input type="hidden" name="kind" value={record.kind} />
      <Select name="col_sep" label="CSV separator" selected="," options={[
        {value:',',label:'Comma (,)'},{value:';',label:'Semicolon (;)'}
      ]} />
      <Field name="csv_file" label="CSV file" type="file" accept=".csv,text/csv" />
      <label class="block text-sm">Or paste your CSV<textarea name="raw_text" /></label>
      <a href={c.req.path + '/sample_csv'} class="link">Download a sample CSV</a>
      <div><Buttonish type="submit">Continue</Buttonish></div><p data-csv-upload-target="status" role="status"></p>
    </form>
  </Panel></>)
})
importWorkflow.put('/imports/:id/upload', async (c) => {
  const id = c.req.param('id')
  if (c.req.header('content-type')?.includes('application/json')) {
    await setImportFile(c.env.DB, id, await jsonObject(c))
    return c.json({ ok: true })
  }
  const data = await c.req.formData()
  const file = data.get('import[csv_file]')
  const text = file instanceof File ? await file.text() : String(data.get('import[raw_file_str]') ?? '')
  const result = Papa.parse<string[]>(text.trim(), { delimiter:String(data.get('col_sep') ?? ',') })
  const [headers, ...rows] = result.data
  if (result.errors.length || !headers?.length || !rows.length)
    throw new InputError('Must be valid CSV with headers and at least one row of data')
  await setImportFile(c.env.DB, id, { headers, filename: file instanceof File ? file.name : 'import.csv' })
  const normalizedRows=rows.map((row)=>row.map((cell)=>cell.trim()))
  for (let index = 0; index < normalizedRows.length;) {
    const batch:string[][]=[]
    let bytes=0
    while(batch.length<25&&index+batch.length<normalizedRows.length) {
      const row=normalizedRows[index+batch.length]
      const size=new TextEncoder().encode(JSON.stringify(row)).byteLength
      if(batch.length&&bytes+size>80_000) break
      batch.push(row);bytes+=size
    }
    await appendDraft(c.env.DB,id,{start:index+1,rows:batch})
    index+=batch.length
  }
  return redirect(c, `/imports/${id}/configuration`)
})

importWorkflow.get('/imports/:id/configuration', async (c) => {
  const [record, accounts, preferences] = await Promise.all([
    getImport(c.env.DB, c.req.param('id')),allAccounts(c.env.DB),first<{date_format:string}>(c.env.DB,'SELECT date_format FROM family_preferences WHERE id=1'),
  ])
  if (!record.row_count) return redirect(c, `/imports/${record.id}/upload`)
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string, any>
  const configuration=(mapping.__configuration??{}) as Record<string,string>
  return render(c, 'Configure import', <>{navigation(record.id, 'configuration')}<Panel title="Configure your import">
    <form method="post" action={c.req.path} class="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="_method" value="put" />
      {fieldsByKind[record.kind].map((field) => <Select name={'map_' + field} label={field.replaceAll('_',' ')} placeholder="(none)"
        required={mandatory[record.kind].includes(field)} selected={String(mapping[field] ?? suggestedColumn(headers,field))}
        options={headers.map((header, index) => ({ label: header, value: String(index) }))} />)}
      {['transactions','trades','mint'].includes(record.kind) && <Select name="account_id" label="Account" options={accountOptions(accounts)}
        selected={record.account_id} placeholder="Use the account column" />}
      {record.kind!=='accounts' && <>
        <Select name="date_format" label="Date format" selected={configuration.dateFormat??preferences?.date_format??'%m-%d-%Y'} options={[
          ['%m-%d-%Y','MM-DD-YYYY'],['%d.%m.%Y','DD.MM.YYYY'],['%d-%m-%Y','DD-MM-YYYY'],['%Y-%m-%d','YYYY-MM-DD'],
          ['%d/%m/%Y','DD/MM/YYYY'],['%Y/%m/%d','YYYY/MM/DD'],['%m/%d/%Y','MM/DD/YYYY'],['%e/%m/%Y','D/MM/YYYY'],['%Y.%m.%d','YYYY.MM.DD'],
        ].map(([value,label])=>({value,label}))} />
        <Select name="number_format" label="Number format" selected={configuration.numberFormat??'1,234.56'}
          options={['1,234.56','1.234,56','1 234,56','1,234'].map((value)=>({value,label:value}))} />
      </>}
      {['transactions','mint'].includes(record.kind) && <Select name="signage_convention" label="Amount type"
        selected={configuration.signageConvention??'inflows_positive'} options={[
          {value:'inflows_positive',label:'Incomes are positive'},{value:'inflows_negative',label:'Incomes are negative'},
        ]} />}
      {record.kind==='trades' && <Select name="signage_convention" label="Quantity sign convention"
        selected={configuration.signageConvention??'inflows_positive'} options={[
          {value:'inflows_positive',label:'Buys are positive qty'},{value:'inflows_negative',label:'Buys are negative qty'},
        ]} />}
      {record.kind==='transactions' && <>
        <Select name="amount_type_strategy" label="Amount type strategy" selected={configuration.amountTypeStrategy??'signed_amount'} options={[
          {value:'signed_amount',label:'Signed amount'},{value:'custom_column',label:'Custom column'},
        ]} />
        <Field name="amount_type_inflow_value" label="Income value for custom column" value={configuration.amountTypeInflowValue} />
      </>}
      <div><Buttonish type="submit">Continue</Buttonish></div>
    </form>
  </Panel></>)
})
importWorkflow.on(['PUT','PATCH','POST'], '/imports/:id/configuration', async (c) => {
  await configureImport(c.env.DB, c.req.param('id'), await form(c))
  return redirect(c, `/imports/${c.req.param('id')}/clean`)
})

importWorkflow.get('/imports/:id/clean', async (c) => {
  const id = c.req.param('id')
  const { page } = pageParams(c.req.query(),20)
  const record=await getImport(c.env.DB,id)
  const mapping=JSON.parse(record.mapping) as Record<string,unknown>
  if(!record.row_count||mandatory[record.kind].some((field)=>typeof mapping[field]!=='number'))
    return redirect(c,`/imports/${id}/configuration`,'Please configure your import before cleaning rows.')
  const errorsOnly=c.req.query('view')==='errors'
  const validation=await inspectImportRows(c.env.DB,record,page,errorsOnly)
  const headers=JSON.parse(record.headers) as string[]
  const listPages=validation.totalPages
  const pageUrl=(value:number)=>`/imports/${id}/clean?${errorsOnly?'view=errors&':''}page=${value}`
  return render(c, 'Clean import', <>{navigation(id, 'clean')}<Panel title="Review imported rows">
    {validation.invalidCount===0 ? <div class="mb-4 flex items-center justify-between gap-3 rounded-lg border border-tertiary bg-container p-3">
      <p class="text-sm text-green-700">Your data has been cleaned.</p><Buttonish href={`/imports/${id}/confirm`}>Next step</Buttonish>
    </div> : <div class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-tertiary bg-container p-3">
      <p class="text-sm text-red-700">{validation.invalidCount} rows have errors. Edit them before continuing.</p>
      <nav class="flex gap-2 text-sm"><a class={errorsOnly?'link':'rounded-lg bg-container-inset px-3 py-2'} href={`/imports/${id}/clean`}>All rows</a>
        <a class={errorsOnly?'rounded-lg bg-container-inset px-3 py-2':'link'} href={`/imports/${id}/clean?view=errors`}>Error rows</a></nav>
    </div>}
    {validation.rows.length ? <div class="overflow-auto"><table class="table"><thead><tr><th>Row</th>{headers.map((header) => <th>{header}</th>)}<th>Validation</th><th>Actions</th></tr></thead>
      <tbody>{validation.rows.map((row) => <tr><td>{row.position}</td>{(JSON.parse(row.cells) as string[]).map((cell) => <td>{cell}</td>)}
        <td class={row.errors.length?'text-red-600 text-xs':'text-green-700 text-xs'}>{row.errors.length?row.errors.join(' '):'Valid'}</td>
        <td><Buttonish variant="ghost" href={`/imports/${id}/rows/${row.position}`} frame="modal">Edit</Buttonish></td></tr>)}</tbody></table></div>
      : <p class="py-6 text-center text-sm text-secondary">{errorsOnly?'No rows with errors.':'No rows to review.'}</p>}
    <div class="flex items-center gap-2 mt-3">
      {page > 1 && <Buttonish href={pageUrl(page-1)} variant="outline">Previous</Buttonish>}
      {page < listPages && <Buttonish href={pageUrl(page+1)} variant="outline">Next</Buttonish>}
    </div>
  </Panel></>)
})
importWorkflow.get('/imports/:id/confirm', async (c) => {
  const id = c.req.param('id')
  const record = await getImport(c.env.DB, id)
  const mapping=JSON.parse(record.mapping) as Record<string,unknown>
  if(!record.row_count||mandatory[record.kind].some((field)=>typeof mapping[field]!=='number'))
    return redirect(c,`/imports/${id}/configuration`,'Please configure your import before confirming.')
  const validation=await inspectImportRows(c.env.DB,record,1,true)
  if(validation.invalidCount) return redirect(c,`/imports/${id}/clean?view=errors`,'Fix invalid rows before confirming the import.')
  const mappings=await importValues(c.env.DB,record)
  const recordMapping=JSON.parse(record.mapping) as Record<string,any>
  return render(c, 'Confirm import', <>{navigation(id, 'confirm')}<Panel title="Confirm your import">
    <p class="text-sm text-secondary mb-4">{record.row_count} rows are ready to import.</p>
    <form action={`/imports/${id}/publish`} method="post" class="space-y-4"><ConfirmMappings mappings={mappings} kind={record.kind} mapping={recordMapping} />
      <Buttonish type="submit">Import data</Buttonish></form>
  </Panel></>)
})
importWorkflow.get('/imports/:id/rows/:position', async (c) => {
  const id = c.req.param('id')
  const [record, body] = await Promise.all([getImport(c.env.DB,id),
    first<{ cells: string }>(c.env.DB, 'SELECT cells FROM import_rows WHERE import_id=? AND position=?', id, Number(c.req.param('position')))])
  if (!body) return c.notFound()
  const names = JSON.parse(record.headers) as string[]
  const cells = JSON.parse(body.cells) as string[]
  const { Dialog } = await import('../../components/DS/buttonish')
  return render(c, 'Edit row', <Dialog title="Edit row"><form method="post" action={c.req.path} data-turbo-frame="_top" class="grid gap-3">
    {cells.map((value, index) => <Field label={names[index]} name={'cell_' + index} value={value} />)}<Buttonish type="submit">Save</Buttonish>
  </form></Dialog>, 200, { frame: 'modal' })
})
importWorkflow.put('/imports/:id/apply_template', async (c) => {
  const data = await form(c)
  const id = c.req.param('id')
  const template = await getImport(c.env.DB, String(data.template_id ?? data['import[template_id]'] ?? ''))
  const source = await getImport(c.env.DB, id)
  const names = JSON.parse(template.headers) as string[]
  const headings = JSON.parse(source.headers) as string[]
  const mapping = Object.fromEntries(Object.entries(JSON.parse(template.mapping) as Record<string,number>)
    .map(([field,index]) => [field,headings.indexOf(names[index])]).filter(([,index]) => Number(index) >= 0))
  await sql(c.env.DB, "UPDATE imports SET mapping=? WHERE id=? AND status='draft'", JSON.stringify(mapping), id).run()
  return redirect(c, `/imports/${id}/configuration`)
})
