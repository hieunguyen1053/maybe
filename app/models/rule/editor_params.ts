import { InputError } from '../application_record'
import type { RuleAction, RuleCondition, RuleGroup } from '../rule'

type Input = Record<string,unknown>
type NestedRow = {fields:Input;children:Map<string,Input>}
export const conditionTypes = {name:'transaction_name',amount:'transaction_amount',merchant:'transaction_merchant'} as const
export const actionTypes = {
  category:'set_transaction_category',merchant:'set_transaction_merchant',tag:'set_transaction_tags',rename:'set_transaction_name',
  ai_category:'auto_categorize',ai_merchant:'auto_detect_merchants',
} as const

export function ruleValue(value:unknown) {
  const scalar = Array.isArray(value)?value.at(-1):value
  return typeof scalar==='string'||typeof scalar==='number'||typeof scalar==='boolean' ? String(scalar) : undefined
}

function enabled(value:unknown) {
  const raw = ruleValue(value)
  return raw!==undefined && !['','0','false','off','f'].includes(raw.toLowerCase())
}

function nestedRows(data:Input,association:string) {
  const prefix = 'rule['+association+']'
  const result = new Map<string,NestedRow>()
  const allowed = new Set(['id','_destroy','value','operator','condition_type','action_type'])
  for (const [key,value] of Object.entries(data)) {
    if (!key.startsWith(prefix)) continue
    const match = /^\[(\d+)\]\[(\w+)\](?:\[(\d+)\]\[(\w+)\])?$/.exec(key.slice(prefix.length))
    if (!match) continue
    const [,index,field,childIndex,childField] = match
    if (childIndex ? field!=='sub_conditions_attributes'||!allowed.has(childField) : !allowed.has(field)) continue
    const row:NestedRow = result.get(index) ?? {fields:{},children:new Map()}
    if (childIndex) {
      const child = row.children.get(childIndex)??{}
      child[childField] = value
      row.children.set(childIndex,child)
    } else row.fields[field] = value
    result.set(index,row)
  }
  return [...result.values()]
}

function merge<T extends {id:string}>(existing:T[],submitted:NestedRow[],build:(input:NestedRow,previous:T|undefined)=>T) {
  const records = [...existing]
  for (const row of submitted) {
    const id = ruleValue(row.fields.id)
    const index = id ? records.findIndex((record)=>record.id===id) : -1
    if (id && index<0) throw new InputError('Rule field not found.',404)
    if (enabled(row.fields._destroy)) {
      if (index>=0) records.splice(index,1)
    } else if (index>=0) records[index] = build(row,records[index])
    else records.push(build(row,undefined))
  }
  return records
}

function condition(fields:Input,previous?:RuleCondition,id=previous?.id??crypto.randomUUID()):RuleCondition {
  const type = ruleValue(fields.condition_type)??(previous?conditionTypes[previous.field]:'')
  const field = Object.entries(conditionTypes).find(([,key])=>key===type)?.[0]
  if (!field) throw new InputError('Invalid rule condition.')
  const operator = ruleValue(fields.operator)??previous?.operator??''
  return {id,field,operator:operator==='like'?'contains':operator,value:ruleValue(fields.value)??previous?.value??''} as RuleCondition
}

function group(row:NestedRow,previous:RuleGroup|undefined):RuleGroup {
  const id = previous?.id??crypto.randomUUID()
  const conditionType = ruleValue(row.fields.condition_type)
  const compound = conditionType===undefined?Boolean(previous?.compound):conditionType==='compound'
  if (!compound) return {id,compound:false,operator:'and',conditions:[condition(row.fields,previous?.conditions[0],id)]}
  const operator = ruleValue(row.fields.operator)??previous?.operator??'and'
  if (operator!=='and' && operator!=='or') throw new InputError('Invalid condition group operator.')
  const children = [...row.children.values()].map((fields)=>({fields,children:new Map<string,Input>()}))
  return {id,compound:true,operator,conditions:merge(previous?.compound?previous.conditions:[],children,(child,prior)=>condition(child.fields,prior))}
}

function action(fields:Input,previous?:RuleAction):RuleAction {
  const type = ruleValue(fields.action_type)??(previous?actionTypes[previous.kind]:'')
  const kind = (Object.keys(actionTypes) as RuleAction['kind'][]).find((key)=>actionTypes[key]===type)
  if (!kind) throw new InputError('Invalid rule action.')
  return {id:previous?.id??crypto.randomUUID(),kind,value:ruleValue(fields.value)??previous?.value??null}
}

export function ruleEditorParams(data:Input,existing:{conditions:RuleGroup[];actions:RuleAction[]}) {
  const nested = Object.keys(data).some((key)=>key.startsWith('rule['))
  const field = (name:string)=>ruleValue(data[nested?'rule['+name+']':name])
  const name = field('name')
  const active = field('active')
  const effectiveDate = field('effective_date')
  const values = {name,active:active===undefined?undefined:Number(enabled(active)),effectiveDate,resourceType:field('resource_type')}
  if (nested) return {...values, conditions:merge(existing.conditions,nestedRows(data,'conditions_attributes'),group),
    actions:merge(existing.actions,nestedRows(data,'actions_attributes'),(row,previous)=>action(row.fields,previous))}

  // Older Workers forms are still accepted while clients move to Rails' nested field names.
  const conditions = new Map<number,Map<number,RuleCondition>>()
  const actions = new Map<number,RuleAction>()
  for (const key in data) {
    const match = /^condition_(\d+)_(\d+)_field$/.exec(key)
    if (match && ruleValue(data[key])) {
      const [,groupIndex,index] = match
      const row = 'condition_'+groupIndex+'_'+index+'_'
      const field = ruleValue(data[key]) as keyof typeof conditionTypes
      const list = conditions.get(Number(groupIndex))??new Map<number,RuleCondition>()
      list.set(Number(index),condition({condition_type:conditionTypes[field],operator:data[row+'operator'],value:data[row+'value']}))
      conditions.set(Number(groupIndex),list)
    }
    const index = key==='action_kind'?'0':/^action_kind_(\d+)$/.exec(key)?.[1]
    if (index!==undefined && ruleValue(data[key])) {
      const kind = ruleValue(data[key]) as RuleAction['kind']
      const value = data[`action_value_${index}_${kind}`]??data['action_value_'+index]??(index==='0'?data.action_value:undefined)
      actions.set(Number(index),action({action_type:actionTypes[kind],value}))
    }
  }
  const ordered = <T>(map:Map<number,T>)=>[...map].sort(([left],[right])=>left-right).map(([,value])=>value)
  const legacy:RuleCondition[] = []
  if (data.contains) legacy.push(condition({condition_type:'transaction_name',operator:'like',value:data.contains}))
  if (data.min) legacy.push(condition({condition_type:'transaction_amount',operator:'>=',value:data.min}))
  if (data.max) legacy.push(condition({condition_type:'transaction_amount',operator:'<=',value:data.max}))
  if (data.merchant_id) legacy.push(condition({condition_type:'transaction_merchant',operator:'=',value:data.merchant_id}))
  const groups:RuleGroup[] = [...conditions].sort(([left],[right])=>left-right).map(([index,children])=>({
    id:crypto.randomUUID(),compound:true,operator:data[`group_${index}_operator`]==='or'?'or':'and',conditions:ordered(children),
  }))
  if (!groups.length && legacy.length) groups.push({id:crypto.randomUUID(),compound:true,operator:'and',conditions:legacy})
  return {...values,conditions:Object.keys(data).some((key)=>/^condition_/.test(key))||groups.length?groups:existing.conditions,
    actions:actions.size?ordered(actions):existing.actions}
}
