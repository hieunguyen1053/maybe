import { Hono } from 'hono'
import { ownerOnly } from './concerns/authentication'
import { redirect, render } from './application_controller'
import { createFamilyExport, downloadFamilyExport, exportFilename, familyExports } from '../models/family_export'
import { familyExportMessage } from '../jobs/family_data_export_job'
import { Buttonish, Dialog, TurboFrame } from '../components/DS/buttonish'
import type { Environment } from '../../config/worker_types'

export const familyExportRoutes = new Hono<Environment>()
familyExportRoutes.get('/family_exports', ownerOnly, async (c) => {
  const exports = await familyExports(c.env.DB)
  const pending = exports.some(({ status }) => status === 'pending' || status === 'processing')
  const labels = { pending: 'Pending', processing: 'Processing', completed: 'Completed', failed: 'Failed' }
  const content = <TurboFrame id="family_exports">
    <div data-controller={pending ? 'refresh-page' : undefined} data-refresh-page-url-value="/family_exports/status">
      {exports.length ? <ul class="space-y-2">{exports.map((record) => <li class="flex items-center justify-between gap-3 py-2 text-sm">
        <span>{exportFilename(record)}</span>
        {record.status === 'completed' ? <a class="font-medium underline" href={`/family_exports/${record.id}/download`} data-turbo="false">Download</a> :
          <span class="text-secondary">{labels[record.status]}</span>}
      </li>)}</ul> : <p class="text-sm text-secondary">No exports yet</p>}
    </div>
  </TurboFrame>
  if (c.req.header('turbo-frame') === 'family_exports') return c.html(content)
  return render(c, 'Data exports', <div class="space-y-4"><div class="flex items-center justify-between"><h1 class="text-xl font-medium">Data exports</h1>
    <Buttonish href="/family_exports/new" icon="download" frame="modal">Export data</Buttonish></div>{content}</div>)
})

familyExportRoutes.get('/family_exports/new', ownerOnly, (c) => render(c, 'Export your data',
  <Dialog title="Export your data" subtitle="Download a copy of your household's financial data.">
    <form method="post" action="/family_exports" class="space-y-4" data-turbo-frame="_top">
      <p class="text-sm text-secondary">Your data will be prepared in a ZIP file. You can download it when the export is complete.</p>
      <Buttonish type="submit">Export data</Buttonish>
    </form>
  </Dialog>, 200, { frame: 'modal' }))

familyExportRoutes.post('/family_exports', ownerOnly, async (c) => {
  const id = await createFamilyExport(c.env.DB, c.get('user').id)
  try { await c.env.JOBS.send({ id: familyExportMessage(id) }) } catch {
    console.warn('Export will be dispatched by the scheduler', { id })
  }
  return redirect(c, '/family_exports', "Export started. You'll be able to download it shortly.")
})

familyExportRoutes.get('/family_exports/status', ownerOnly, async (c) => c.json({
  active: (await familyExports(c.env.DB)).some(({ status }) => status === 'pending' || status === 'processing'),
}))
familyExportRoutes.get('/family_exports/:id/download', ownerOnly, async (c) => {
  const archive = await downloadFamilyExport(c.env.DB, c.req.param('id'))
  if (!archive) return redirect(c, '/family_exports', 'Export not ready for download')
  return c.body(archive.body, 200, {
    'Content-Type': 'application/zip',
    'Content-Length': String(archive.record.size),
    'Content-Disposition': `attachment; filename="${exportFilename(archive.record)}"`,
    'Cache-Control': 'no-store',
  })
})
