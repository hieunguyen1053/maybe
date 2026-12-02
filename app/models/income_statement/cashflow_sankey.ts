import { currencyData, Money } from '../../../lib/money'
import { categoryColors } from '../category'
import type { Category } from '../ledger'
import { type cashflowTotals, uncategorizedFlow } from './totals'

type CashflowTotals = Awaited<ReturnType<typeof cashflowTotals>>
type Amount = InstanceType<typeof Money>
export type CashflowCategory = Pick<Category, 'id' | 'name' | 'color' | 'parent_id'>
export type SankeyData = {
  nodes: { name: string; value: number; percentage: number; color: string }[]
  links: { source: number; target: number; value: number; percentage: number; color: string }[]
  currency_symbol: string
}

const successColor = 'var(--color-success)'
const uncategorizedColor = '#737373'

export function cashflowSankey(totals: CashflowTotals, categories: CashflowCategory[]): SankeyData {
  const categoryById = new Map(categories.map((category) => [category.id, category]))
  const roots = categories.filter((category) => !category.parent_id)
  const rootIds = new Set(roots.map((category) => category.id))

  function groupByRoot(values: Map<string, Amount>) {
    const groups = new Map<string, Amount>()
    for (const [id, value] of values) {
      const category = categoryById.get(id)
      const rootId = category?.parent_id ?? id
      if (rootId !== uncategorizedFlow && !rootIds.has(rootId)) continue
      groups.set(rootId, (groups.get(rootId) ?? new Money(0)).plus(value))
    }
    const total = [...groups.values()].reduce((sum, amount) => sum.plus(amount), new Money(0)).toDecimalPlaces(2)
    return { groups, total }
  }

  const income = groupByRoot(totals.income)
  const expenses = groupByRoot(totals.expenses)
  const nodes: SankeyData['nodes'] = [{ name:'Cash Flow', value:income.total.toNumber(), percentage:100, color:successColor }]
  const links: SankeyData['links'] = []

  function addNode(name: string, value: Amount, base: Amount, color: string, inbound: boolean) {
    const rounded = value.toDecimalPlaces(2)
    if (rounded.isZero()) return
    const percentage = base.isZero() ? 0 : rounded.div(base).times(100).toDecimalPlaces(1).toNumber()
    const index = nodes.length
    nodes.push({ name, value:rounded.toNumber(), percentage, color })
    links.push({ source:inbound ? index : 0, target:inbound ? 0 : index, value:rounded.toNumber(), percentage, color })
  }

  const labels = [...roots, { id:uncategorizedFlow, name:'Uncategorized', color:uncategorizedColor }]
  for (const { groups, total, inbound } of [{ ...income, inbound:true }, { ...expenses, inbound:false }]) {
    for (const category of labels) {
      const value = groups.get(category.id)
      if (!value) continue
      const color = category.color.trim() || (inbound ? categoryColors[Math.floor(Math.random() * categoryColors.length)] : uncategorizedColor)
      addNode(category.name, value, total, color, inbound)
    }
  }

  const surplus = income.total.minus(expenses.total)
  if (surplus.gt(0)) addNode('Surplus', surplus, income.total, successColor, false)
  return { nodes, links, currency_symbol:currencyData(totals.currency).symbol }
}
