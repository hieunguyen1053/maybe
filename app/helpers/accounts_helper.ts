import { accountables } from '../models/account/accountable'
import { depositorySubtypes } from '../models/depository'
import { investmentSubtypes } from '../models/investment'
import type { Account } from '../models/ledger'
import { loanSubtypes } from '../models/loan'
import { propertySubtypes } from '../models/property'

export function accountPageId(id:string) { return `container_account_${id}` }

const longSubtypeLabels:Partial<Record<Account['type'],ReadonlyMap<string,string>>> = {
  depository:new Map(depositorySubtypes),
  investment:new Map(investmentSubtypes),
  loan:new Map(loanSubtypes.map(({value,label})=>[value,label])),
  property:new Map(propertySubtypes.map(({value,label})=>[value,label])),
}

const shortSubtypeLabels:Partial<Record<Account['type'],Record<string,string>>> = {
  depository:{hsa:'HSA',cd:'CD',money_market:'MM'},
  investment:{hsa:'HSA',ira:'IRA'},
  loan:{student:'Student',auto:'Auto',other:'Other'},
  property:{condominium:'Condo'},
}

export function accountSubtypeLabel(account:Pick<Account,'type'|'subtype'>,format:'short'|'long') {
  const fallback = accountables.find(({type})=>type===account.type)!.group
  if (!account.subtype) return fallback
  const short = shortSubtypeLabels[account.type]
  if (format==='short' && short && Object.hasOwn(short,account.subtype)) return short[account.subtype]
  return longSubtypeLabels[account.type]?.get(account.subtype)??fallback
}
