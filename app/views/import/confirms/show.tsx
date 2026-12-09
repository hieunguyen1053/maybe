import { Buttonish } from '../../../components/DS/buttonish'
import type { ImportMappingStep } from '../../../models/import/mapping'
import { importNavigation } from '../../imports/_nav'
import { ImportMappingForm } from '../mappings/_form'

export function MapImport({ id, index, steps, disabled }: { id:string; index:number; steps:ImportMappingStep[]; disabled:boolean }) {
  const step = steps[index]
  const base = `/imports/${id}/confirm`
  const next = index === steps.length - 1 ? `/imports/${id}` : `${base}?step=${index+2}`
  return <>{importNavigation(id,'map')}
    <div class="mx-auto max-w-3xl space-y-6 pb-10">
      <nav class="flex justify-center gap-2" aria-label="Mapping steps">
        {steps.map(({title}, position) => <a href={`${base}?step=${position+1}`} aria-label={title} aria-current={index===position?'step':undefined}
          class={`h-1 w-5 rounded-xl ${index===position ? 'bg-primary' : 'bg-container-inset'}`} />)}
      </nav>
      <h1 class="text-3xl text-primary font-medium text-center">{step.title}</h1>
      {step.field === 'account' && step.rows.some((row) => !row.key && !row.valid) &&
        <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-container p-3 border border-secondary text-sm">
          <p>Choose an account for unassigned rows.</p><Buttonish href={`/accounts/new?return_to=${encodeURIComponent(`${base}?step=${index+1}`)}`} frame="modal">Create account</Buttonish>
        </div>}
      <div class="bg-container-inset rounded-xl p-1 overflow-x-auto">
        <div class="min-w-[500px]">
          <div class="grid grid-cols-3 gap-3 items-center px-4 py-3 text-xs font-medium text-secondary uppercase">
            <span>{step.label} in CSV</span><span>{step.label} in iFinance</span><span class="justify-self-end">Rows</span>
          </div>
          <div class="rounded-lg bg-container shadow-border-xs divide-y divide-tertiary">
            {step.rows.map((row) => <ImportMappingForm id={id} step={step} row={row} disabled={disabled} />)}
          </div>
        </div>
      </div>
      <div class="flex justify-center"><Buttonish href={next} icon="arrow-right">Next</Buttonish></div>
    </div>
  </>
}
