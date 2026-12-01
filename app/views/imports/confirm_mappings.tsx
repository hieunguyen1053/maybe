import { importMapKey } from '../../jobs/application_job'
import type { Account, Category, Tag } from '../../models/ledger'
import { Select, accountOptions } from '../layouts/application'
import type { ImportKind } from '../../jobs/application_job'

export type ImportMappings = {
  values: Record<string, string[]>
  accounts: Account[]
  categories: Category[]
  tags: Tag[]
}

export function ConfirmMappings({ mappings, kind, mapping, defaultDateFormat='%m-%d-%Y' }: {
  mappings: ImportMappings; kind: ImportKind; mapping: Record<string, any>; defaultDateFormat?: string
}) {
  const types = [
    { value: 'depository', label: 'Depository' }, { value: 'investment', label: 'Investment' },
    { value: 'property', label: 'Property' }, { value: 'vehicle', label: 'Vehicle' },
    { value: 'crypto', label: 'Crypto' }, { value: 'other_asset', label: 'Other asset' },
    { value: 'credit_card', label: 'Credit card' }, { value: 'loan', label: 'Loan' },
    { value: 'other_liability', label: 'Other liability' },
  ]
  return <div class="space-y-4">
    {kind === 'accounts' && mappings.values.entity_type?.length ? <section><h3 class="text-sm font-medium mb-2">Map account types</h3>
      <div class="grid gap-3 sm:grid-cols-2">{mappings.values.entity_type.map((value) => {
        const known = types.find((item) => item.label.toLowerCase() === value.toLowerCase())
        return <Select name={importMapKey('entity_type',value)} label={value} selected={known?.value} options={types} required />
      })}</div></section> : null}
    {['transactions','mint','trades'].includes(kind) && mappings.values.account?.length ? <section><h3 class="text-sm font-medium mb-2">Map accounts</h3>
      <div class="grid gap-3 sm:grid-cols-2">{mappings.values.account.map((value) => {
        const existing = mappings.accounts.find((account)=>account.name.toLowerCase()===value.toLowerCase())
        return <Select name={importMapKey('account',value)} label={value} selected={existing?.id ?? '__new__'} options={[
          {value:'__new__',label:'Add as new account'},...accountOptions(mappings.accounts)]} />
      })}</div></section> : null}
    {['transactions','mint'].includes(kind) && mappings.values.category?.length ? <section><h3 class="text-sm font-medium mb-2">Map categories</h3>
      <div class="grid gap-3 sm:grid-cols-2">{mappings.values.category.map((value) => {
        const existing=mappings.categories.find((category)=>category.name.toLowerCase()===value.toLowerCase())
        return <Select name={importMapKey('category',value)} label={value} selected={existing?.id ?? '__new__'} options={[
          {value:'__new__',label:'Add as new category'},...mappings.categories.map((item)=>({value:item.id,label:item.name}))]} />
      })}</div></section> : null}
    {['transactions','mint'].includes(kind) && mappings.values.tags?.length ? <section><h3 class="text-sm font-medium mb-2">Map tags</h3>
      <div class="grid gap-3 sm:grid-cols-2">{mappings.values.tags.map((value) => {
        const existing=mappings.tags.find((tag)=>tag.name.toLowerCase()===value.toLowerCase())
        return <Select name={importMapKey('tags',value)} label={value} selected={existing?.id ?? '__new__'} options={[
          {value:'__new__',label:'Add as new tag'},...mappings.tags.map((item)=>({value:item.id,label:item.name}))]} />
      })}</div></section> : null}
    {kind !== 'accounts' && <section class="grid gap-3 sm:grid-cols-2">
      <Select name="date_format" label="Date format" selected={mapping.__configuration?.dateFormat ?? mapping.__date_format ?? defaultDateFormat} options={[
        ['%m-%d-%Y','MM-DD-YYYY'],['%d.%m.%Y','DD.MM.YYYY'],['%d-%m-%Y','DD-MM-YYYY'],['%Y-%m-%d','YYYY-MM-DD'],
        ['%d/%m/%Y','DD/MM/YYYY'],['%Y/%m/%d','YYYY/MM/DD'],['%m/%d/%Y','MM/DD/YYYY'],['%e/%m/%Y','D/MM/YYYY'],['%Y.%m.%d','YYYY.MM.DD'],
      ].map(([value,label])=>({value,label}))} />
      <Select name="number_format" label="Number format" selected={mapping.__configuration?.numberFormat ?? mapping.__number_format ?? '1,234.56'}
        options={['1,234.56','1.234,56','1 234,56','1,234'].map((value)=>({value,label:value}))} />
      {['transactions','mint'].includes(kind) && <Select name="signage_convention" label="Amount type"
        selected={mapping.__configuration?.signageConvention ?? mapping.__signage_convention ?? 'inflows_positive'}
        options={[{value:'inflows_positive',label:'Incomes are positive'},{value:'inflows_negative',label:'Incomes are negative'}]} />}
      {kind === 'transactions' && <>
        <Select name="amount_type_strategy" label="Amount type strategy"
          selected={mapping.__configuration?.amountTypeStrategy ?? mapping.__amount_type_strategy ?? 'signed_amount'}
          options={[{value:'signed_amount',label:'Signed amount'},{value:'custom_column',label:'Custom column'}]} />
        {mapping.entity_type !== undefined && <Select name="amount_type_inflow_value" label="Income value"
          selected={mapping.__configuration?.amountTypeInflowValue ?? mapping.__amount_type_inflow_value ?? mappings.values.entity_type?.[0]}
          options={(mappings.values.entity_type ?? []).map((value)=>({value,label:value}))} />}
      </>}
      {kind === 'trades' && <Select name="signage_convention" label="Quantity sign convention"
        selected={mapping.__configuration?.signageConvention ?? mapping.__signage_convention ?? 'inflows_positive'}
        options={[{value:'inflows_positive',label:'Buys are positive qty'},{value:'inflows_negative',label:'Buys are negative qty'}]} />}
    </section>}
  </div>
}
