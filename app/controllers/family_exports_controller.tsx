import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { familyTimeZone } from '../models/application_record'
import { createFamilyExport, downloadFamilyExport, exportFilename, familyExports } from '../models/family_export'
import { familyExportMessage } from '../jobs/family_data_export_job'
import { FamilyExportList } from '../views/family_exports/_list'
import { NewFamilyExport } from '../views/family_exports/new'
import { noticePath, redirect, redirectAlert, render } from './application_controller'

export const familyExportRoutes = new Hono<Environment>()
familyExportRoutes.use('/family_exports/*',async(c,next)=>{
  if (c.get('user').role!=='owner') return redirectAlert(c,'/','Access denied')
  return next()
})

familyExportRoutes.get('/family_exports',async(c)=>{
  const [exports,timeZone] = await Promise.all([familyExports(c.env.DB),familyTimeZone(c.env.DB)])
  return c.html(<FamilyExportList exports={exports} timeZone={timeZone} />)
})

familyExportRoutes.get('/family_exports/new',(c)=>render(c,'Export your data',<NewFamilyExport />,200,{frame:'modal'}))

familyExportRoutes.post('/family_exports',async(c)=>{
  const id = await createFamilyExport(c.env.DB,c.get('user').id)
  try { await c.env.JOBS.send({id:familyExportMessage(id)}) } catch {
    console.warn('Export will be dispatched by the scheduler',{id})
  }
  const target = noticePath('/settings/profile',"Export started. You'll be able to download it shortly.")
  c.header('Vary','Accept')
  if (c.req.header('Accept')?.includes('text/vnd.turbo-stream.html')) {
    return c.html(<turbo-stream action="redirect" target={target}><template></template></turbo-stream>,200,
      {'Content-Type':'text/vnd.turbo-stream.html; charset=UTF-8'})
  }
  return redirect(c,target)
})

familyExportRoutes.get('/family_exports/status',async(c)=>c.json({
  active:(await familyExports(c.env.DB)).some(({status})=>status==='pending'||status==='processing'),
}))

familyExportRoutes.get('/family_exports/:id/download',async(c)=>{
  const archive = await downloadFamilyExport(c.env.DB,c.req.param('id'))
  if (archive===undefined) return c.notFound()
  if (archive===null) return redirectAlert(c,'/settings/profile','Export not ready for download')
  return c.body(archive.body,200,{
    'Content-Type':'application/zip',
    'Content-Length':String(archive.record.size),
    'Content-Disposition':`attachment; filename="${exportFilename(archive.record)}"`,
    'Cache-Control':'no-store',
  })
})
