import { sql, touchLedger } from './application_record'
export const categoryColors = [
  '#e99537', '#4da568', '#6471eb', '#db5a54', '#df4e92',
  '#c44fe9', '#eb5429', '#61c9ea', '#805dee', '#6ad28a',
] as const

export const familyMerchantColors = categoryColors
export const tagColors = categoryColors

export const categoryIconCodes = [
  'bus', 'circle-dollar-sign', 'ambulance', 'apple', 'award', 'baby', 'battery', 'lightbulb', 'bed-single', 'beer',
  'bluetooth', 'book', 'briefcase', 'building', 'credit-card', 'camera', 'utensils', 'cooking-pot', 'cookie', 'dices',
  'drama', 'dog', 'drill', 'drum', 'dumbbell', 'gamepad-2', 'graduation-cap', 'house', 'hand-helping', 'ice-cream-cone',
  'phone', 'piggy-bank', 'pill', 'pizza', 'printer', 'puzzle', 'ribbon', 'shopping-cart', 'shield-plus', 'ticket', 'trees',
] as const

export async function bootstrapCategories(db:D1Database) {
  const defaults=[
    ['Income','#e99537','circle-dollar-sign','income'],['Loan Payments','#6471eb','credit-card','expense'],['Fees','#6471eb','credit-card','expense'],
    ['Entertainment','#df4e92','drama','expense'],['Food & Drink','#eb5429','utensils','expense'],['Shopping','#e99537','shopping-cart','expense'],
    ['Home Improvement','#6471eb','house','expense'],['Healthcare','#4da568','pill','expense'],['Personal Care','#4da568','pill','expense'],
    ['Services','#4da568','briefcase','expense'],['Gifts & Donations','#61c9ea','hand-helping','expense'],['Transportation','#df4e92','bus','expense'],
    ['Travel','#df4e92','plane','expense'],['Rent & Utilities','#db5a54','lightbulb','expense'],
  ] as const
  const now=new Date().toISOString()
  const results = await db.batch([...defaults.map(([name,color,icon,classification])=>sql(db,
    `INSERT INTO categories(id,name,classification,color,icon,created_at,updated_at,family_id)
      SELECT ?,?,?,?,?,?,?,f.family_id FROM family_preferences f WHERE f.id=1
      AND NOT EXISTS(SELECT 1 FROM categories WHERE family_id=f.family_id AND name=?) ON CONFLICT DO NOTHING`,
    crypto.randomUUID(),name,classification,color,icon,now,now,name)),touchLedger(db)])
  return results.slice(0,-1).reduce((sum,result)=>sum+(result.meta.changes??0),0)
}
