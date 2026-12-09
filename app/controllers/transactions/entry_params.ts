type Form = Record<string,string|string[]>
const entryFields = ['name','date','amount','currency','notes','nature'] as const

function last(input:string|string[]|undefined) {
  return Array.isArray(input)?input.at(-1):input
}

export function transactionEntryParams(data:Form,creating=false) {
  const nested = Object.keys(data).some((key)=>key.startsWith('entry['))
  const entry = (key:string)=>last(data[`entry[${key}]`]??data[key])
  const transaction = (key:string)=>last(data[`entry[entryable_attributes][${key}]`]??data[key])
  const type = last(data['entry[entryable_type]'])
  const excluded = entry('excluded')??last(data.excluded_default)
  const tags = data['entry[entryable_attributes][tag_ids][]']??data['entry[entryable_attributes][tag_ids]']??
    data['tag_ids[]']??data.tag_ids??(data.tag_ids_present==='1'?[]:undefined)
  const fields:Record<string,string|string[]|undefined> = {
    ...Object.fromEntries(entryFields.map((key)=>[key,entry(key)])),
    account_id:creating||!nested?entry('account_id'):undefined,
    description:!nested?last(data.description):undefined,
    category_id:transaction('category_id'),merchant_id:transaction('merchant_id'),
    transaction_kind:transaction('kind')??last(data.transaction_kind_default)??last(data.transaction_kind),
    tag_ids:tags===undefined?undefined:(Array.isArray(tags)?tags:[tags]).filter((tag)=>tag.trim()),
    excluded:excluded==='true'?'1':excluded,
  }
  if (nested && !entry('amount')) fields.nature=undefined
  return {nested,fields,type,entryableId:last(data['entry[entryable_attributes][id]'])}
}
