import { Buttonish, Icon } from '../../../components/DS/buttonish'
import { csvDateFormats, fieldsByKind, mandatory, type ImportRow } from '../../../jobs/application_job'
import type { CsvCell } from '../../../models/import/csv'
import { mappingFields } from '../../../models/import/mapping'
import { importEditable } from '../../../models/import/lifecycle'
import { Select } from '../../layouts/application'
import { importNavigation } from '../../imports/_nav'

const aliases: Record<string,string[]> = {
  date:['date','transaction date'], amount:['amount','transaction amount','balance'], name:['name','description','original description'],
  currency:['currency'], category:['category'], tags:['tags','labels'], account:['account','account name'], notes:['notes'],
  entity_type:['entity_type','transaction type','account type','type'], ticker:['ticker','symbol'],
  exchange_operating_mic:['exchange_operating_mic','exchange','mic'], qty:['qty','quantity','shares'], price:['price'],
}

function suggestedColumn(headers: string[], field: string) {
  const index = headers.findIndex((header)=>aliases[field]?.includes(header.toLowerCase().trim().replace(/\*$/,'')))
  return index < 0 ? '' : String(index)
}

export function ConfigureImport({ record, preferences, sample, offerTemplate, inflowValues }: {
  record:ImportRow; preferences?:string; sample:CsvCell[][]; offerTemplate:boolean; inflowValues:string[]
}) {
  const path = `/imports/${record.id}`
  const nav = importNavigation(record.id,'configuration',mappingFields(record).length>0)
  if (offerTemplate) return <>{nav}<section class="mx-auto my-12 max-w-lg rounded-lg border border-secondary bg-container p-4 space-y-3">
    <h1 class="font-medium flex items-center gap-2"><Icon name="check" />Template configuration found</h1>
    <p class="text-sm text-secondary">Apply the configuration from the previous import for this account.</p>
    <div class="flex flex-wrap gap-2"><Buttonish href={`${path}/configuration`} variant="outline">Manually configure</Buttonish>
      <form method="post" action={`${path}/apply_template`} data-turbo-frame="_top">
        <input type="hidden" name="_method" value="put" />
        <Buttonish type="submit">Apply template</Buttonish>
      </form>
    </div>
  </section></>
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping)
  const options = (mapping.__configuration ?? {}) as Record<string,string>
  const frozen = !importEditable(record)
  const transaction = record.kind === 'transactions'
  const customColumn = options.amountTypeStrategy === 'custom_column'
  const configured = mapping.__templatePending || mandatory[record.kind].every((key)=>typeof mapping[key]==='number')
  const columns = headers.map((label,index)=>({label,value:String(index)}))
  const amountTypeColumn = String(mapping.entity_type ?? (configured ? '' : suggestedColumn(headers,'entity_type')))
  const selectedInflow = inflowValues.includes(options.amountTypeInflowValue) ? options.amountTypeInflowValue : ''
  const control = (field:string, label:string, values:{value:string;label:string}[], selected:string) =>
    <Select name={`import[${field}]`} label={label} options={values} selected={selected} disabled={frozen} />
  const signChoices = [
    {value:'inflows_positive',label:record.kind==='trades'?'Buys are positive qty':'Incomes are positive'},
    {value:'inflows_negative',label:record.kind==='trades'?'Buys are negative qty':'Incomes are negative'},
  ]
  return <>{nav}<section class="mx-auto max-w-lg space-y-6 pb-8">
    <div class="text-center space-y-2"><h1 class="text-3xl font-medium text-primary">Configure your import</h1>
      <p class="text-sm text-secondary">Select the columns that correspond to each field in your CSV.</p></div>
    <form class="space-y-3" method="post" action={`${path}/configuration`} data-controller={transaction && !frozen ? 'import-configuration' : undefined}
      data-import-configuration-values-url-value={transaction ? `${path}/configuration/amount_type_values` : undefined}>
      <input type="hidden" name="_method" value="patch" />
      {fieldsByKind[record.kind].filter((field)=>(field !== 'account' || !record.account_id) && !(transaction && field==='entity_type')).map((field)=><Select name={`map_${field}`}
        label={field.replaceAll('_',' ')} placeholder={mandatory[record.kind].includes(field) ? 'Select column' : 'Leave empty'}
        required={mandatory[record.kind].includes(field)} disabled={frozen}
        selected={String(mapping[field] ?? (configured ? '' : suggestedColumn(headers,field)))} options={columns} />)}
      {record.kind!=='accounts' && <div class="grid sm:grid-cols-2 gap-3">
        {control('date_format','Date format',csvDateFormats.map(([label,value])=>({value,label})),options.dateFormat ?? preferences ?? '%m-%d-%Y')}
        {control('number_format','Number format',['1,234.56','1.234,56','1 234,56','1,234'].map((value)=>({value,label:value})),options.numberFormat ?? '1,234.56')}
      </div>}
      {!transaction && record.kind!=='accounts' && control('signage_convention',record.kind==='trades' ? 'Quantity sign convention' : 'Amount type',
        signChoices,options.signageConvention ?? 'inflows_positive')}
      {transaction && <>
        <label class="grid gap-1.5"><span class="text-sm font-medium">Amount type strategy</span>
          <select name="import[amount_type_strategy]" class="form-field__input" data-import-configuration-target="strategy"
            data-action="change->import-configuration#strategyChanged" disabled={frozen} required>
            <option value="signed_amount" selected={!customColumn}>Signed amount</option>
            <option value="custom_column" selected={customColumn}>Custom column</option>
          </select>
        </label>
        <fieldset hidden={customColumn} disabled={frozen || customColumn} data-import-configuration-target="signed">
          {control('signage_convention','Amount type',signChoices,options.signageConvention ?? 'inflows_positive')}
        </fieldset>
        <fieldset hidden={!customColumn} disabled={frozen || !customColumn} data-import-configuration-target="custom" class="space-y-3">
          <label class="grid gap-1.5"><span class="text-sm font-medium">Amount type column</span>
            <select name="map_entity_type" class="form-field__input" data-import-configuration-target="column" required
              data-action="change->import-configuration#columnChanged">
              <option value="" selected={!amountTypeColumn}>Select column</option>
              {columns.map(({label,value})=><option value={value} selected={value===amountTypeColumn}>{label}</option>)}
            </select>
          </label>
          <label class="grid gap-1.5"><span class="text-sm font-medium">Income value</span>
            <select name="import[amount_type_inflow_value]" class="form-field__input" data-import-configuration-target="inflow" required>
              <option value="" selected={!selectedInflow}>Select value</option>
              {inflowValues.map((value)=><option value={value} selected={value===selectedInflow}>{value}</option>)}
            </select>
          </label>
          <p class="text-sm text-destructive" role="status" data-import-configuration-target="status"></p>
        </fieldset>
      </>}
      {!frozen && <Buttonish type="submit" classes="w-full justify-center">Apply configuration</Buttonish>}
    </form>
    <div class="rounded-xl bg-container-inset overflow-x-auto p-3"><table class="w-full text-sm">
      <caption class="text-left text-secondary pb-2">Sample data from your uploaded CSV</caption>
      <thead><tr>{headers.map((header)=><th class="text-left px-3 py-2">{header}</th>)}</tr></thead>
      <tbody>{sample.map((row)=><tr class="bg-container">{row.map((cell)=><td class="px-3 py-2 border-t border-tertiary">{cell}</td>)}</tr>)}</tbody>
    </table></div>
  </section></>
}
