import { z } from 'zod'
import { activateRule } from '../../jobs/application_job'
import { InputError, sql } from '../application_record'
import { actionsFor, familyRules, findRule, groupsFor, previewRule, saveRule } from '../rule'
import { day, id, money, name, pageInput, queryPage, requestId, type ToolRegistry } from './tools'

const condition = z.discriminatedUnion('field',[
  z.object({field:z.literal('name'),operator:z.enum(['=','contains']),value:name}),
  z.object({field:z.literal('amount'),operator:z.enum(['=','!=','>','>=','<','<=']),value:money}),
  z.object({field:z.literal('merchant'),operator:z.literal('='),value:id}),
])
const ruleFields = {
  name:name.optional(),active:z.boolean().optional(),effective_date:day.nullable().optional(),
  conditions:z.array(z.object({operator:z.enum(['and','or']),conditions:z.array(condition).min(1).max(20)})).max(20).optional(),
  actions:z.array(z.object({kind:z.enum(['category','merchant','tag','rename','ai_category','ai_merchant']),value:id.nullable().optional()})).min(1).max(6),
}
const record=z.object({rule_id:id})

function structuredRule(input:Partial<z.output<z.ZodObject<typeof ruleFields>>>) {
  return {conditions:input.conditions?.map((group)=>({id:crypto.randomUUID(),compound:true,operator:group.operator,
    conditions:group.conditions.map((item)=>({...item,id:crypto.randomUUID()}))})),
  actions:input.actions?.map((item)=>({...item,id:crypto.randomUUID(),value:item.value??null}))}
}

export function registerRules({db,env,familyId,register,createOnce}:ToolRegistry) {
  async function get(ruleId:string) {
    const rule=await findRule(db,ruleId)
    if (!rule) throw new InputError('Rule not found.',404)
    return rule
  }
  register('list_rules','List household transaction rules.',z.object(pageInput),'read',(page)=>
    queryPage(db,page,'SELECT id,name,active,effective_date FROM rules WHERE family_id=? ORDER BY name,id',familyId))
  register('get_rule','Get rule conditions and actions.',record,'read',async({rule_id})=>{
    const rule=await get(rule_id)
    return {id:rule.id,name:rule.name,active:Boolean(rule.active),effective_date:rule.effective_date,
      conditions:groupsFor(rule),actions:actionsFor(rule)}
  })
  register('create_rule','Create a transaction rule with conditions and actions.',z.strictObject({
    ...ruleFields,request_id:requestId,
  }),'create',async(input)=>{
    const id=await createOnce('create_rule',input,(receipt)=>saveRule(db,{...input,effective_date:input.effective_date??undefined},
      undefined,{...structuredRule(input),receipt}))
    return {id}
  })
  register('update_rule','Update the supplied rule fields. A supplied conditions or actions array replaces that field.',
    record.extend(z.object(ruleFields).partial().shape),'change',async({rule_id,...input})=>{
      await saveRule(db,{...input,effective_date:input.effective_date===null?'':input.effective_date},rule_id,structuredRule(input))
      return {id:rule_id}
    })
  register('delete_rule','Permanently delete a transaction rule.',record,'change',async({rule_id})=>{
    const deleted=await sql(db,'DELETE FROM rules WHERE id=? AND '+familyRules,rule_id).run()
    if (!deleted.meta.changes) throw new InputError('Rule not found.',404)
    return {deleted_id:rule_id}
  })
  register('preview_rule','Count transactions that match a rule and return a sample with the planned actions.',record,'read',async({rule_id})=>{
    const rule=await get(rule_id)
    const preview=await previewRule(db,rule)
    return {count:preview.count,sample:preview.sample.map(({transaction_id,id,name,amount,date})=>({id:transaction_id??id,name,amount,date})),
      actions:actionsFor(rule)}
  })
  register('apply_rule','Activate a rule and schedule applying it to matching transactions.',
    record.extend({request_id:requestId}),'change',async(input)=>{
      const operation_id=await createOnce('apply_rule',input,(receipt)=>activateRule(env,input.rule_id,receipt))
      return {operation_id}
    })
}
