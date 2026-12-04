import { Icon, TurboFrame } from '../../components/DS/buttonish'
import { localTimestampFormatter } from '../../helpers/date'
import { exportFilename, type FamilyExport } from '../../models/family_export'

export function FamilyExportList({exports,timeZone}:{exports:FamilyExport[];timeZone:string}) {
  const pending = exports.some(({status})=>status==='pending'||status==='processing')
  const format = localTimestampFormatter(timeZone)
  return <TurboFrame id="family_exports">
    <div class="mt-4 space-y-3 max-h-96 overflow-y-auto" data-controller={pending?'refresh-page':undefined}
      data-refresh-page-url-value={pending?'/family_exports':undefined} data-refresh-page-frame-value={pending?'true':undefined}
      data-refresh-page-interval-value={pending?3000:undefined}>
      {exports.length?exports.map((record)=><div id={`family_export_${record.id}`} class="flex items-center justify-between gap-3 bg-container p-4 rounded-lg border border-primary">
        <div><p class="text-sm font-medium text-primary">Export from {format(record.created_at,'%B %d, %Y at %I:%M %p')}</p>
          <p class="text-xs text-secondary">{exportFilename(record)}</p></div>
        {record.status==='completed'?<a class="flex items-center gap-2 text-sm font-medium text-primary hover:text-primary-hover"
          href={`/family_exports/${record.id}/download`} data-turbo="false"><Icon name="download" />Download</a>
          :record.status==='failed'?<div class="flex items-center gap-2 text-sm text-destructive"><Icon name="triangle-alert" size="sm" color="current" />Failed</div>
          :<div class="flex items-center gap-2 text-sm text-secondary"><span class="animate-spin w-4 h-4 rounded-full border-2 border-secondary border-t-transparent" />Exporting...</div>}
      </div>):<p class="text-sm text-secondary text-center py-4">No exports yet</p>}
    </div>
  </TurboFrame>
}
