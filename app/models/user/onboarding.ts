import { InputError } from '../application_record'

export const onboardingGoals = [
  {id:'unified_accounts',label:'See all my accounts in one place',icon:'layers'},
  {id:'cashflow',label:'Understand cashflow and expenses',icon:'banknote'},
  {id:'budgeting',label:'Manage financial plans and budgeting',icon:'pie-chart'},
  {id:'partner',label:'Manage finances with a partner',icon:'users'},
  {id:'investments',label:'Track investments',icon:'area-chart'},
  {id:'optimization',label:'Analyze and optimize accounts',icon:'settings-2'},
  {id:'reduce_stress',label:'Reduce financial stress or anxiety',icon:'frown'},
] as const

export type OnboardingUpdate = {step:'preferences'|'member_profile'} | {step:'goals';goals:string[]}

export function selectedOnboardingGoals(input:unknown) {
  const goals = Array.isArray(input)?input:input===undefined?[]:[input]
  if (goals.some((goal)=>typeof goal!=='string'||!onboardingGoals.some(({id})=>id===goal)))
    throw new InputError('Select valid onboarding goals.')
  return [...new Set(goals)] as string[]
}
