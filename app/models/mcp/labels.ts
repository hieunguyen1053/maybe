import { z } from 'zod'
import { first, InputError } from '../application_record'
import { bootstrapCategories } from '../category'
import { deleteLabel, saveLabel } from '../ledger'
import { id, name, pageInput, queryPage, requestId, type ToolRegistry } from './tools'

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()
const labelTypes = [
  {noun:'category',table:'categories',fields:{name,color,classification:z.enum(['income','expense']),parent_id:id.nullable().optional(),icon:name.optional()}},
  {noun:'tag',table:'tags',fields:{name,color}},
  {noun:'merchant',table:'merchants',fields:{name}},
] as const

export function registerLabels({db,familyId,register,createOnce}:ToolRegistry) {
  for (const {noun,table,fields} of labelTypes) {
    const shape=z.strictObject(fields)
    const owned = table==='merchants'?"family_id=? AND type='FamilyMerchant'":'family_id=?'
    const visible = table==='merchants'?"(family_id=? OR type='ProviderMerchant')":owned
    const record=z.object({id})
    async function load(labelId:string) {
      const label=await first<Record<string,unknown>>(db,`SELECT * FROM ${table} WHERE id=? AND ${owned}`,labelId,familyId)
      if (!label) throw new InputError('Item not found.',404)
      return label
    }
    register(`list_${table}`,`List ${table} available for transaction classification.`,z.object(pageInput),'read',(page)=>
      queryPage(db,page,`SELECT * FROM ${table} WHERE ${visible} ORDER BY name COLLATE NOCASE,id`,familyId))
    register(`create_${noun}`,`Create a household ${noun}.`,shape.extend({request_id:requestId}),'create',async(input)=>{
      const id=await createOnce(`create_${noun}`,input,(receipt)=>saveLabel(db,table,input,undefined,receipt))
      return {id}
    })
    register(`update_${noun}`,`Update a household ${noun}.`,record.extend(shape.partial().shape),'change',async({id,...changes})=>{
      const existing=await load(id)
      await saveLabel(db,table,{...existing,...changes},id)
      return {id}
    })
    register(`delete_${noun}`,`Delete a household ${noun}.`,
      table==='merchants'?record:record.extend({replacement_id:id.optional()}),'change',async({id,...input})=>{
        await load(id)
        await deleteLabel(db,table,id,'replacement_id' in input?String(input.replacement_id):undefined)
        return {deleted_id:id}
      })
  }
  register('create_default_categories','Create missing default household categories.',z.object({}),'create',async()=>
    ({created:await bootstrapCategories(db)}))
}
