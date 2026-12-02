import { Buttonish, Icon, type IconName } from '../../components/DS/buttonish'
import type { ImportRow } from '../../jobs/application_job'
import type { ImportMappingStep } from '../../models/import/mapping'
import { importNavigation } from './_nav'

export function ReadyImport({ record, steps }: { record:ImportRow; steps:ImportMappingStep[] }) {
  const primary: { label:string; count:number; icon:IconName } = record.kind === 'accounts'
    ? { label:'Accounts', count:record.row_count, icon:'layers' } : { label:'Transactions', count:record.row_count, icon:'credit-card' }
  const creation = { category:{ label:'Categories', icon:'shapes' }, tags:{ label:'Tags', icon:'tags' }, account:{ label:'Accounts', icon:'layers' } } as const
  const summary = [primary, ...steps.flatMap((step) => step.field === 'entity_type' ? [] : [{ ...creation[step.field],
    count:step.rows.filter(({ value }) => value === '__new__').length }])]
  return <>{importNavigation(record.id,'confirm',steps.length>0)}
    <section class="mx-auto max-w-2xl space-y-4">
      <div class="text-center space-y-2">
        <h1 class="text-3xl text-primary font-medium">Confirm your import data</h1>
        <p class="text-secondary text-sm">Review the items that will be added when you publish this import.</p>
      </div>
      <dl class="rounded-xl bg-container shadow-border-xs divide-y divide-tertiary">
        {summary.map(({label,count,icon}) => <div class="px-5 py-3 flex justify-between items-center text-sm">
          <dt class="flex items-center gap-3"><Icon name={icon} />{label}</dt><dd>{count}</dd>
        </div>)}
      </dl>
      <form action={`/imports/${record.id}/publish`} method="post">
        <Buttonish type="submit" classes="w-full justify-center">Publish import</Buttonish>
      </form>
    </section>
  </>
}
