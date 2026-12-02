import { accountTypes, type Account, type Category, type Tag } from '../ledger'
import type { ImportRow } from '../../jobs/application_job'

const mappingTypes = {
  category:{ type:'Import::CategoryMapping', mappable:'Category', label:'Category', title:'Assign your categories' },
  tags:{ type:'Import::TagMapping', mappable:'Tag', label:'Tag', title:'Assign your tags' },
  account:{ type:'Import::AccountMapping', mappable:'Account', label:'Account', title:'Assign your accounts' },
  entity_type:{ type:'Import::AccountTypeMapping', mappable:null, label:'Account type', title:'Assign your account types' },
} as const

export type MappingField = keyof typeof mappingTypes
export type MappingChoices = Partial<Record<MappingField, Record<string,string>>>
export type ImportMappingCatalog = {
  values: Record<string,string[]>; counts: Record<string,Record<string,number>>; accounts: Account[]; categories: Category[]; tags: Tag[]
}
export const newResourceChoice = 'internal_new_resource'

export function mappingFields(record: Pick<ImportRow,'kind'|'account_id'>): MappingField[] {
  if (record.kind === 'accounts') return ['entity_type']
  if (record.kind === 'trades') return record.account_id ? [] : ['account']
  return record.account_id ? ['category','tags'] : ['category','tags','account']
}

function keyToken(key: string) {
  return [...new TextEncoder().encode(key)].map((byte) => byte.toString(16).padStart(2,'0')).join('')
}

export function importMapKey(field: string, key: string) {
  return `resource_${field}_${keyToken(key)}`
}

export function mappedResource(resources: MappingChoices, field: MappingField, key = '') {
  return resources[field]?.[keyToken(key.trim())]
}

export function mappingPatch(field: MappingField, key: string, value: string): MappingChoices {
  return { [field]:{ [keyToken(key)]:value } }
}

export function importTags(raw?: string) {
  if (!raw?.trim()) return ['']
  const values = raw.replace(/\|+$/,'')
  return values ? values.split('|').map((tag)=>tag.trim()) : []
}

const accountTypeOptions = Object.entries(accountTypes).map(([value,label]) => ({ value,label,canonical:label.replaceAll(' ','') }))

export function normalizeMappingChoice(field: MappingField, value: string) {
  if (field === 'entity_type') {
    if (value === 'Checking' || value === 'Savings') return 'depository'
    return accountTypeOptions.find(({ canonical,label }) => value === canonical || value === label)?.value ?? value
  }
  return value === newResourceChoice ? '__new__' : value
}

export function importMappingSteps(record: ImportRow, catalog: ImportMappingCatalog, choices: MappingChoices) {
  return mappingFields(record).map((field) => {
    const definition = mappingTypes[field]
    const models = field === 'category' ? catalog.categories : field === 'tags' ? catalog.tags : field === 'account' ? catalog.accounts : []
    const required = field === 'account' || field === 'entity_type'
    const options = field === 'entity_type' ? accountTypeOptions.map(({value,label}) => ({ value,label }))
      : models.map(({id,name}) => ({ value:id,label:name }))
    const rows = (catalog.values[field] ?? []).map((key) => {
      const canCreate = Boolean(key && definition.mappable)
      const existing = key ? models.find(({name})=>name===key) : undefined
      const stored = mappedResource(choices,field,key)
      const value = stored === undefined ? existing?.id ?? (canCreate ? '__new__' : '') : normalizeMappingChoice(field,stored)
      const valid = value === '' ? !required : value === '__new__' ? canCreate : options.some((option) => option.value === value)
      return { id:importMapKey(field,key), key, value, canCreate, valid, count:catalog.counts[field]?.[key] ?? 0 }
    })
    return { ...definition, field, rows, required, options }
  })
}

export type ImportMappingStep = ReturnType<typeof importMappingSteps>[number]
