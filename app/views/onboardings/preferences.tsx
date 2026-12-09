import type { User } from '../../../config/worker_types'
import { currencyOptions, formatMoney } from '../../../lib/money'
import { Buttonish } from '../../components/DS/buttonish'
import { languageOptions } from '../../helpers/languages_helper'
import { dateFormats, displayDate, shiftDate } from '../../models/period'
import { Select } from '../layouts/application'
import { chartSeries } from '../pages/dashboard'

const amounts = [200,200,220,220,220,220,220,220,230,230,250,250,265,265,265]
const currencies = currencyOptions('name')
const dates = dateFormats.map(([label,value])=>({label,value}))
const themes = [{value:'system',label:'System'},{value:'light',label:'Light'},{value:'dark',label:'Dark'}]

export function OnboardingPreferences({user,familyId,currency,dateFormat,theme,day,selectedLocale}:{
  user:User;familyId:string;currency:string;dateFormat:string;theme:User['theme'];day:string;selectedLocale:string
}) {
  const series = chartSeries(amounts.map((amount,index)=>({date:shiftDate(day,index-14),value:String(amount),previous:String(amounts[index-1]??amount)})),currency,'up',user.family_locale)
  return <div class="grow max-w-lg w-full mx-auto bg-surface flex flex-col justify-center md:py-0 py-6 px-4 md:px-0" data-controller="onboarding">
    <div class="space-y-1 mb-6">
      <h1 class="text-2xl font-medium">Configure your preferences</h1>
      <p class="text-secondary text-sm">Let's configure your preferences.</p>
    </div>
    <div class="p-1 bg-alpha-black-25 mb-2 rounded-lg">
      <div class="bg-container p-4 rounded-lg flex gap-4 md:gap-8 shadow-border-xs">
        <div class="space-y-2">
          <p class="text-secondary text-sm">Example account</p>
          <p class="text-primary font-medium text-2xl">{formatMoney('2325.25',currency,{locale:selectedLocale})}</p>
          <p class="text-sm"><span class="text-green-500 theme-dark:text-green-400 font-medium">+{formatMoney('78.90',currency,{locale:selectedLocale})}</span>{' '}
            <span class="text-green-500 theme-dark:text-green-400 font-medium">(+{formatMoney('6.39',currency,{locale:selectedLocale})})</span>{' '}
            <span class="text-secondary">as of {displayDate('2024-10-23',dateFormat)}</span></p>
        </div>
        <div class="flex items-center w-2/5"><div class="h-12 w-full">
          <div id="previewChart" class="h-full w-full" data-controller="time-series-chart"
            data-time-series-chart-data-value={JSON.stringify(series)} data-time-series-chart-use-labels-value="false"
            data-time-series-chart-use-tooltip-value="false" />
        </div></div>
      </div>
    </div>
    <p class="text-secondary text-xs mb-4">Preview how data displays based on preferences.</p>
    <form method="post" action={`/users/${user.id}`} data-turbo="false" class="space-y-4">
      <input type="hidden" name="_method" value="patch" />
      <input type="hidden" name="user[redirect_to]" value="goals" />
      <input type="hidden" name="user[set_onboarding_preferences_at]" value="1" />
      <input type="hidden" name="user[family_attributes][id]" value={familyId} />
      <Select label="Color theme" name="user[theme]" options={themes} selected={theme} data-action="onboarding#setTheme" />
      <Select label="Language" name="user[family_attributes][locale]" options={languageOptions} selected={selectedLocale} required data-action="onboarding#setLocale" />
      <Select label="Currency" name="user[family_attributes][currency]" options={currencies} selected={currency} required data-action="onboarding#setCurrency" />
      <Select label="Date format" name="user[family_attributes][date_format]" options={dates} selected={dateFormat} required data-action="onboarding#setDateFormat" />
      <Buttonish type="submit" classes="w-full justify-center">Complete</Buttonish>
    </form>
  </div>
}
