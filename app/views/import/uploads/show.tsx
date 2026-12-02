import { Buttonish } from '../../../components/DS/buttonish'
import { Tabs } from '../../../components/DS/tabs'
import type { ImportRow } from '../../../jobs/application_job'
import type { Account } from '../../../models/ledger'
import { mappingFields } from '../../../models/import/mapping'
import { importEditable } from '../../../models/import/lifecycle'
import { Field, Notice, Select } from '../../layouts/application'
import { importNavigation } from '../../imports/_nav'

export function UploadImport({ record, accounts, tab, separator, error, pasted }: {
  record:ImportRow; accounts:Pick<Account,'id'|'name'>[]; tab:string; separator:string; error?:string; pasted?:string
}) {
  const action = `/imports/${record.id}/upload`
  const frozen = !importEditable(record)
  const mode = tab === 'csv-paste' ? 'csv-paste' : 'csv-upload'
  const upload = (paste:boolean) => <form method="post" action={action} enctype="multipart/form-data" data-turbo="false"
    data-controller="csv-upload" data-action="submit->csv-upload#upload" data-import-id={record.id} class="space-y-3">
    <input type="hidden" name="_method" value="patch" />
    <input type="hidden" name="kind" value={record.kind} />
    <input type="hidden" name="tab" value={paste ? 'csv-paste' : 'csv-upload'} />
    <Select name="import[col_sep]" label="CSV separator" selected={separator} disabled={frozen} options={[
      {value:',',label:'Comma (,)'},{value:';',label:'Semicolon (;)'}
    ]} />
    {(record.kind==='transactions' || record.kind==='trades') && <Select name="import[account_id]" label="Account (optional)"
      selected={record.account_id} placeholder="Multi-account import" disabled={frozen}
      options={accounts.map(({id,name})=>({value:id,label:name}))} />}
    {paste ? <textarea class="form-field__input" name="import[raw_file_str]" aria-label="CSV data" rows={10} required disabled={frozen}
      placeholder="Paste your CSV file contents here">{pasted ?? ''}</textarea> :
      <div class="flex min-h-36 items-center justify-center rounded-xl border border-dashed border-secondary p-4">
        <Field name="import[csv_file]" label="CSV file" type="file" accept=".csv,text/csv" required disabled={frozen} />
      </div>}
    {!frozen && <Buttonish type="submit" classes="w-full justify-center">Upload CSV</Buttonish>}
    <p data-csv-upload-target="status" class="text-sm text-secondary" role="status"></p>
  </form>
  return <>{importNavigation(record.id,'upload',mappingFields(record).length>0)}
    <div class="mx-auto max-w-md space-y-4">
      <div class="text-center space-y-2"><h1 class="text-3xl text-primary font-medium">Import your data</h1>
        <p class="text-sm text-secondary">Upload a CSV or paste its contents.</p></div>
      <Notice error message={error} />
      <Tabs testid="import-tabs" active={mode} urlParamKey="tab" tabs={[
        {id:'csv-upload',name:'Upload CSV',content:upload(false)}, {id:'csv-paste',name:'Copy & Paste',content:upload(true)},
      ]} />
      <a href={`${action}/sample_csv`} class="block text-center text-sm underline" data-turbo="false">Download a sample CSV</a>
    </div>
  </>
}
