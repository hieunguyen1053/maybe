import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { first, InputError, optional, required, sql } from '../models/application_record'
import { csvDateFormats } from '../jobs/application_job'
import { periods } from '../models/period'
import { countries } from '../models/countries'
import { form, redirect, render } from './application_controller'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { Field, Panel, Select } from '../views/layouts/application'

export const onboardingRoutes=new Hono<Environment>()

const goals=[
  ['unified_accounts','See all my accounts in one place'],['cashflow','Understand cashflow and expenses'],
  ['budgeting','Manage financial plans and budgeting'],['partner','Manage finances with a partner'],
  ['investments','Track investments'],['optimization','Analyze and optimize accounts'],['reduce_stress','Reduce financial stress or anxiety'],
] as const

onboardingRoutes.get('/onboarding',async(c)=>{
  const family=await first<{country:string}>(c.env.DB,'SELECT country FROM family_preferences WHERE id=1')
  return render(c,'Welcome',<Dialog title="Welcome to iFinance">
  <p class="text-sm text-secondary mb-4">Let’s set up the basics for your household.</p>
  {(() => {
    const user=c.get('user')
    const [legacyFirst,...legacyLast]=user.name.split(/\s+/)
    return <form method="post" action="/onboarding" class="space-y-3">
      <Field name="first_name" label="First name" value={user.first_name??legacyFirst} required />
      <Field name="last_name" label="Last name" value={user.last_name??legacyLast.join(' ')} required />
      {user.role==='owner'&&<><Field name="family_name" label="Household name" required />
        <Select name="country" label="Country" selected={family?.country ?? 'VN'} required options={countries.map(({value,label})=>({value,label}))} /></>}
      <Buttonish type="submit">Continue</Buttonish>
    </form>
  })()}
</Dialog>,200,{frame:'modal'})
})

onboardingRoutes.post('/onboarding',async(c)=>{
  const data=await form(c)
  const user=c.get('user')
  let firstName=typeof data.first_name==='string'?optional(data.first_name,'First name',120):user.first_name??null
  let lastName=typeof data.last_name==='string'?optional(data.last_name,'Last name',120):user.last_name??null
  if(typeof data.name==='string'&&data.first_name===undefined&&data.last_name===undefined) {
    const [legacyFirst,...legacyLast]=required(data.name,'Name',120).split(/\s+/)
    firstName=legacyFirst;lastName=legacyLast.join(' ')||null
  }
  const name=[firstName,lastName].filter((part):part is string=>Boolean(part)).join(' ')||user.email
  const statements=[
    sql(c.env.DB,'UPDATE users SET name=?,first_name=?,last_name=? WHERE id=?',name,firstName,lastName,user.id),
  ]
  if(user.role==='owner') {
    const country=required(data.country,'Country',2).toUpperCase()
    if(!countries.some((item)=>item.value===country)) throw new InputError('Select a valid country.')
    statements.push(sql(c.env.DB,'UPDATE family_preferences SET name=?,country=? WHERE id=1',
      required(data.family_name,'Household name',120),country))
  }
  await c.env.DB.batch(statements)
  return redirect(c,'/onboarding/preferences')
})

onboardingRoutes.get('/onboarding/preferences',async(c)=>{
  const [family,user]=await Promise.all([
    first<{name:string;currency:string;date_format:string;locale:string;timezone:string;country:string}>(c.env.DB,'SELECT * FROM family_preferences WHERE id=1'),
    first<{theme:string;default_period:string}>(c.env.DB,'SELECT theme,default_period FROM users WHERE id=?',c.get('user').id),
  ])
  return render(c,'Configure preferences',<div class="mx-auto max-w-lg space-y-4">
    <header class="text-center space-y-2"><h1 class="text-3xl font-medium">Configure your preferences</h1>
      <p class="text-sm text-secondary">Choose how iFinance displays dates and your dashboard.</p></header>
    <Panel title={family?.name ?? 'Household'}><form method="post" action="/onboarding/preferences" class="grid gap-3">
      <label class="grid gap-1.5"><span class="text-sm font-medium">Currency</span><input value={family?.currency ?? 'VND'} disabled /></label>
      <Select name="date_format" label="Date format" selected={family?.date_format ?? '%m-%d-%Y'} required
        options={csvDateFormats.map(([label,value])=>({value,label}))} />
      <Select name="theme" label="Color theme" selected={user?.theme ?? 'system'} options={[
        {value:'system',label:'System'},{value:'light',label:'Light'},{value:'dark',label:'Dark'}
      ]} />
      <Select name="default_period" label="Default dashboard period" selected={user?.default_period ?? 'last_30_days'}
        options={Object.entries(periods).map(([value,[label]])=>({value,label}))} />
      <Buttonish type="submit">Continue</Buttonish>
    </form></Panel>
  </div>)
})

onboardingRoutes.post('/onboarding/preferences',async(c)=>{
  const data=await form(c)
  const dateFormat=required(data.date_format,'Date format',20)
  if(!csvDateFormats.some(([,value])=>value===dateFormat)) throw new InputError('Select a valid date format.')
  const theme=data.theme==='light'||data.theme==='dark' ? data.theme : 'system'
  const period=typeof data.default_period==='string' && Object.hasOwn(periods,data.default_period) ? data.default_period : 'last_30_days'
  const now=new Date().toISOString()
  await c.env.DB.batch([
    sql(c.env.DB,'UPDATE family_preferences SET date_format=? WHERE id=1',dateFormat),
    sql(c.env.DB,'UPDATE users SET theme=?,default_period=?,set_onboarding_preferences_at=? WHERE id=?',theme,period,now,c.get('user').id),
  ])
  return redirect(c,'/onboarding/goals')
})

onboardingRoutes.get('/onboarding/goals',(c)=>render(c,'Your goals',<div class="mx-auto max-w-lg space-y-4">
  <header class="text-center space-y-2"><h1 class="text-2xl font-medium">What brings you to iFinance?</h1>
    <p class="text-sm text-secondary">Select the goals that matter to your household.</p></header>
  <form method="post" action="/onboarding/goals" class="space-y-3">
    {goals.map(([value,label])=><label class="flex items-center gap-3 p-4 rounded-lg border border-tertiary cursor-pointer hover:bg-container">
      <input type="checkbox" name="goals" value={value} /><span class="text-sm">{label}</span>
    </label>)}
    <Buttonish type="submit" classes="w-full justify-center">Finish setup</Buttonish>
  </form>
</div>))

onboardingRoutes.post('/onboarding/goals',async(c)=>{
  const data=await form(c)
  const selected=Array.isArray(data.goals)?data.goals:typeof data.goals==='string'?[data.goals]:[]
  if(selected.some((value)=>!goals.some(([key])=>key===value))) throw new InputError('Select valid onboarding goals.')
  const stamp=new Date().toISOString()
  await sql(c.env.DB,'UPDATE users SET goals=?,set_onboarding_goals_at=?,onboarded_at=? WHERE id=?',
    JSON.stringify(selected),stamp,stamp,c.get('user').id).run()
  return redirect(c,'/')
})

onboardingRoutes.get('/onboarding/trial',(c)=>redirect(c,'/'))
