import { currencyData, Money } from '../../../lib/money'
import { categoryColors } from '../category'
import type { IncomeStatementPeriod } from '../income_statement'

type Amount = InstanceType<typeof Money>
export type SankeyData = {
  nodes: { name: string; value: number; percentage: number; color: string }[]
  links: { source: number; target: number; value: number; percentage: number; color: string }[]
  currency_symbol: string
}
export type CashflowGraph = {currency:string;data:SankeyData}

const successColor = 'var(--color-success)'
const uncategorizedColor = '#737373'

export function cashflowSankey(totals:IncomeStatementPeriod): CashflowGraph {
  const income = totals.income.total.toDecimalPlaces(2)
  const expenses = totals.expenses.total.toDecimalPlaces(2)
  const nodes: SankeyData['nodes'] = [{ name:'Cash Flow', value:income.toNumber(), percentage:100, color:successColor }]
  const links: SankeyData['links'] = []

  function addNode(name: string, value: Amount, base: Amount, color: string, inbound: boolean) {
    const rounded = value.toDecimalPlaces(2)
    if (rounded.isZero()) return
    const percentage = base.isZero() ? 0 : rounded.div(base).times(100).toDecimalPlaces(1).toNumber()
    const index = nodes.length
    nodes.push({ name, value:rounded.toNumber(), percentage, color })
    links.push({ source:inbound ? index : 0, target:inbound ? 0 : index, value:rounded.toNumber(), percentage, color })
  }

  for (const {categories,total,inbound} of [{categories:totals.income.categories,total:income,inbound:true},
    {categories:totals.expenses.categories,total:expenses,inbound:false}]) {
    for (const category of categories) {
      if (category.amount.isZero()) continue
      const color = category.color.trim() || (inbound ? categoryColors[Math.floor(Math.random() * categoryColors.length)] : uncategorizedColor)
      addNode(category.name,category.amount,total,color,inbound)
    }
  }

  const surplus = income.minus(expenses)
  if (surplus.gt(0)) addNode('Surplus',surplus,income,successColor,false)
  return {currency:totals.currency,data:{nodes,links,currency_symbol:currencyData(totals.currency).symbol}}
}
