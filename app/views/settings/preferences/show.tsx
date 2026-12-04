import type { User } from '../../../../config/worker_types'
import { languageOptions, timezoneOptions } from '../../../helpers/languages_helper'
import { countries } from '../../../models/countries'
import { dateFormats } from '../../../models/period'
import { currencyOptions } from '../../../../lib/money'
import { Select } from '../../layouts/application'
import { SettingsSection } from '../_section'

export type Preferences = { family_id:string; currency:string; date_format:string; timezone:string; locale:string; country:string }
const periodOptions = [
  ['last_day','Last Day'],['current_week','Current Week'],['last_7_days','Last 7 Days'],
  ['current_month','Current Month'],['last_30_days','Last 30 Days'],['last_90_days','Last 90 Days'],
  ['current_year','Current Year'],['last_365_days','Last 365 Days'],['last_5_years','Last 5 Years'],
].map(([value,label])=>({value,label}))
const dateOptions = dateFormats.map(([label,value])=>({value,label}))
const countryOptions = countries.map(({value,label})=>({value,label}))
const currencies = currencyOptions('name')

export function PreferencesShow({user,family}:{user:User;family:Preferences}) {
  const action = '/users/'+user.id
  return <>
    <h1 class="text-primary text-3xl md:text-xl font-medium">Preferences</h1>
    <SettingsSection title="General" subtitle="Configure your preferences">
      <form method="post" action={action} class="space-y-4" data-controller="auto-submit-form">
        <input type="hidden" name="_method" value="patch" />
        <input type="hidden" name="user[redirect_to]" value="preferences" />
        <input type="hidden" name="user[family_attributes][id]" value={family.family_id} />
        <Select label="Currency" name="user[family_attributes][currency]" options={currencies} selected={family.currency} disabled />
        <Select label="Language" name="user[family_attributes][locale]" selected={family.locale}
          options={languageOptions} data-auto-submit-form-target="auto" />
        <Select label="Timezone" name="user[family_attributes][timezone]" options={timezoneOptions(family.timezone)} selected={family.timezone} data-auto-submit-form-target="auto" />
        <Select label="Date format" name="user[family_attributes][date_format]" options={dateOptions} selected={family.date_format} data-auto-submit-form-target="auto" />
        <Select label="Default Period" name="user[default_period]" options={periodOptions} selected={user.default_period} data-auto-submit-form-target="auto" />
        <Select label="Country" name="user[family_attributes][country]" options={countryOptions} selected={family.country} data-auto-submit-form-target="auto" />
        <p class="text-xs italic pl-2 text-secondary">Please note, we are still working on translations for various languages. Please see the <a href="https://github.com/maybe-finance/maybe/issues/1225" target="_blank" rel="noopener" class="underline">I18n issue</a> for more information.</p>
      </form>
    </SettingsSection>
    <SettingsSection title="Theme" subtitle="Choose a preferred theme for the app">
      <form method="post" action={action} id="theme_form" class="flex flex-col md:flex-row justify-between items-center gap-4"
        data-controller="auto-submit-form" data-auto-submit-form-trigger-event-value="change">
        <input type="hidden" name="_method" value="patch" />
        <input type="hidden" name="user[redirect_to]" value="preferences" />
        {(['Light','Dark','System'] as const).map((label)=>{
          const theme = label.toLowerCase()
          return <label class="group w-full flex-1 cursor-pointer" for={'theme_'+theme}>
            <div class="text-center transition-all duration-200 p-3 rounded-lg hover:bg-surface-hover cursor-pointer has-checked:bg-surface-hover has-checked:border has-checked:border-primary has-checked:shadow-xs">
              <div aria-hidden="true" class={`theme-preview-${theme} h-44 mb-2 bg-contain bg-no-repeat bg-center`}></div>
              <input class="sr-only" id={'theme_'+theme} type="radio" name="user[theme]" value={theme}
                checked={user.theme===theme} data-auto-submit-form-target="auto" data-action="theme#updateTheme" />
              <span class={theme==='system'?'flex items-center gap-2 justify-center':'text-sm font-medium text-primary'}>{label}</span>
            </div>
          </label>
        })}
      </form>
    </SettingsSection>
  </>
}
