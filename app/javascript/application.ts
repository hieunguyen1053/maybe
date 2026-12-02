import { Application, Controller } from '@hotwired/stimulus'
import * as Turbo from '@hotwired/turbo'
import AppLayout from './controllers/app_layout_controller'
import Theme from './controllers/theme_controller'
import AutoSubmitForm from './controllers/auto_submit_form_controller'
import Category from './controllers/category_controller.js'
import ColorAvatar from './controllers/color_avatar_controller.js'
import MoneyField from './controllers/money_field_controller.js'
import BulkSelect from './controllers/bulk_select_controller'
import Hotkey from './controllers/hotkey_controller'
import Chart from './controllers/time_series_chart_controller'
import Sankey from './controllers/sankey_chart_controller'
import Donut from './controllers/donut_chart_controller'
import Tabs from '../components/DS/tabs_controller'
import Dialog from '../components/DS/dialog_controller'
import Menu from '../components/DS/menu_controller'
import Tooltip from '../components/DS/tooltip_controller.js'
import ConfirmDialog from './controllers/confirm_dialog_controller'
import Papa from 'papaparse'
import QRCode from 'qrcode'
import '../assets/tailwind/worker.css'

const app = Application.start()

Object.defineProperty(window, 'Turbo', { value: Turbo, configurable: true })
Turbo.StreamActions.redirect = function () {
  const target = this.target
  if (target) Turbo.visit(target)
}

class WorkerAppLayout extends AppLayout {
  static values = { userId: String }
}

app.register('app-layout', WorkerAppLayout)
app.register('theme', Theme)
app.register('auto-submit-form', AutoSubmitForm)
app.register('category', Category)
app.register('color-avatar', ColorAvatar)
app.register('money-field', MoneyField)
app.register('bulk-select', BulkSelect)
app.register('hotkey', Hotkey)
app.register('time-series-chart', Chart)
app.register('sankey-chart', Sankey)
app.register('donut-chart', Donut)
app.register('DS--tabs', Tabs)
app.register('DS--dialog', Dialog)
app.register('DS--menu', Menu)
app.register('DS--tooltip', Tooltip)
app.register('confirm-dialog', ConfirmDialog)

class BudgetForm extends Controller<HTMLFormElement> {
  toggleAutoFill(event: Event) {
    const params=(event as Event & {params:{income:{key:string;value:string};spending:{key:string;value:string}}}).params
    const checked=(event.target as HTMLInputElement).checked
    for(const suggestion of [params.income,params.spending]) {
      const input=this.element.querySelector<HTMLInputElement>(`[name="${suggestion.key}"]`)
      if(input) input.value=checked?suggestion.value:''
    }
  }
}
app.register('budget-form',BudgetForm)

class RuleCondition extends Controller<HTMLElement> {
  static targets=['field','operator','textValue','merchantValue','textInput','merchantSelect']
  static values={operatorOptions:Object}
  declare fieldTarget:HTMLSelectElement
  declare operatorTarget:HTMLSelectElement
  declare textValueTarget:HTMLElement
  declare merchantValueTarget:HTMLElement
  declare textInputTarget:HTMLInputElement
  declare merchantSelectTarget:HTMLSelectElement
  declare operatorOptionsValue:Record<string,{value:string;label:string}[]>

  connect() { this.sync() }

  sync() {
    const kind=this.fieldTarget.value
    const options=this.operatorOptionsValue[kind]??[]
    const selected=this.operatorTarget.value
    this.operatorTarget.replaceChildren(...options.map(({value,label})=>{
      const option=document.createElement('option')
      option.value=value
      option.textContent=label
      return option
    }))
    this.operatorTarget.value=options.some(({value})=>value===selected)?selected:options[0]?.value??''
    const isMerchant=kind==='merchant'
    this.textValueTarget.hidden=isMerchant
    this.merchantValueTarget.hidden=!isMerchant
    this.textInputTarget.disabled=isMerchant
    this.merchantSelectTarget.disabled=!isMerchant
    this.textInputTarget.type=kind==='amount'?'number':'text'
    if(kind==='amount') this.textInputTarget.step='any'
    else this.textInputTarget.removeAttribute('step')
  }
}
app.register('rule-condition',RuleCondition)

class TradeForm extends Controller<HTMLFormElement> {
  connect() {
    this.syncSecurity()
  }

  syncSecurity(event?: Event) {
    const security=this.element.querySelector<HTMLSelectElement>('[name="security_id"]')
    const ticker=this.element.querySelector<HTMLInputElement>('[name="model[manual_ticker]"]')
    if(!security||!ticker) return
    if(event?.target===ticker&&ticker.value.trim()) security.value=''
    ticker.required=!security.value
  }

  syncCurrency(event: Event) {
    const account=event.target as HTMLSelectElement
    const currency=account.selectedOptions[0]?.textContent?.split(' · ').at(-1)?.trim()
    const currencySelect=this.element.querySelector<HTMLSelectElement>('[name="model[currency]"]')
    if(currency&&currencySelect?.querySelector(`option[value="${CSS.escape(currency)}"]`)) {
      currencySelect.value=currency
      currencySelect.dispatchEvent(new Event('change',{bubbles:true}))
    }
  }

  changeType(event: Event & { params: { url: string; key: string } }) {
    const select=event.target as HTMLSelectElement
    const url=new URL(event.params.url,window.location.origin)
    url.searchParams.set(event.params.key,select.value)
    const accountId=this.element.querySelector<HTMLSelectElement>('[name="account_id"]')?.value
    if(accountId) url.searchParams.set('account_id',accountId)
    const visit=Turbo.visit as unknown as (location:URL,options:{frame:string})=>void
    visit(url,{frame:'modal'})
  }
}
app.register('trade-form',TradeForm)

class OAuthFormPost extends Controller<HTMLFormElement> {
  connect() {
    if(this.element.dataset.submitted==='1') return
    this.element.dataset.submitted='1'
    this.element.requestSubmit()
  }
}
app.register('oauth-form-post',OAuthFormPost)

Turbo.config.forms.confirm = (data) => {
  const element = document.getElementById('confirm-dialog')
  const controller = element && app.getControllerForElementAndIdentifier(element, 'confirm-dialog') as unknown as
    { handleConfirm(rawData: string): Promise<boolean> } | null
  return controller ? controller.handleConfirm(data) : Promise.resolve(window.confirm(data))
}

async function requestJson<T>(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, headers: { ...init.headers, Accept: 'application/json' } })
  if (response.redirected) throw new Error('Your session has expired. Sign in again.')
  const result = await response.json()
  if (!response.ok) throw new Error(result.message ?? 'The request could not be completed.')
  return result as T
}

function postJson<T>(path: string, data: unknown) {
  return requestJson<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
}

class CsvUpload extends Controller<HTMLFormElement> {
  static targets = ['status']
  declare statusTarget: HTMLElement

  async upload(event: SubmitEvent) {
    event.preventDefault()
    const button = event.submitter as HTMLButtonElement
    button.disabled = true
    try {
      const values = new FormData(this.element)
      const uploaded = values.get('csv_file')
      const file = uploaded instanceof File && uploaded.size ? uploaded : null
      const raw = file ? await file.text() : String(values.get('raw_text') ?? '')
      if (!raw.trim()) throw new Error('Choose a CSV file or paste CSV data.')
      const result = Papa.parse<string[]>(raw.trim(), { delimiter: String(values.get('col_sep') ?? ',') })
      const [first, ...data] = result.data
      if (result.errors.length || !first?.length || !data.length) throw new Error('CSV must include headers and at least one valid row.')
      const headers = first
      const existing = this.element.dataset.importId
      const filename = file?.name ?? 'import.csv'
      if (existing) await requestJson(`/imports/${existing}/upload`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, headers }) })
      const { id } = existing ? { id: existing } : await postJson<{ id: string }>('/imports/drafts', { kind: values.get('kind'), filename, headers })
      const normalizedRows=data.map((row)=>row.map((cell)=>cell.trim()))
      for (let offset = 0; offset < normalizedRows.length;) {
        const batch: string[][] = []
        let bytes = 0
        while (batch.length < 25 && offset + batch.length < normalizedRows.length) {
          const row = normalizedRows[offset + batch.length]
          const size = new Blob([JSON.stringify(row)]).size
          if (batch.length && bytes + size > 80_000) break
          batch.push(row)
          bytes += size
        }
        await postJson(`/imports/${id}/rows`, { start: offset + 1, rows: batch })
        offset += batch.length
        this.statusTarget.textContent = `Saved ${offset.toLocaleString('en-US')} / ${normalizedRows.length.toLocaleString('en-US')} rows.`
      }
      window.location.assign(`/imports/${id}${existing ? '/configuration' : ''}`)
    } catch (error) {
      this.statusTarget.textContent = error instanceof Error ? error.message : 'Unable to read the CSV file.'
      button.disabled = false
    }
  }
}

class AvatarUpload extends Controller<HTMLFormElement> {
  static targets = ['status']
  declare statusTarget: HTMLElement

  async upload(event: SubmitEvent) {
    event.preventDefault()
    const file = new FormData(this.element).get('avatar')
    if (!(file instanceof File)) return
    const button = event.submitter as HTMLButtonElement
    button.disabled = true
    try {
      if (file.size > 10_000_000) throw new Error('Image must be smaller than 10 MB.')
      const image = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = 256
      canvas.height = 256
      const size = Math.min(image.width, image.height)
      canvas.getContext('2d')?.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, 256, 256)
      image.close()
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85))
      if (!blob) throw new Error('Unable to process the image.')
      await requestJson('/settings/avatar', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type } })
      window.location.reload()
    } catch (error) {
      this.statusTarget.textContent = error instanceof Error ? error.message : 'Unable to save the image.'
      button.disabled = false
    }
  }
}

class RefreshPage extends Controller {
  static values = { url: String }
  declare urlValue: string
  timer?: number

  connect() {
    this.timer = window.setInterval(async () => {
      try {
        const { active } = await requestJson<{ active: boolean }>(this.urlValue)
        if (!active) window.location.reload()
      } catch { if (this.timer) window.clearInterval(this.timer) }
    }, 2000)
  }

  disconnect() { if (this.timer) window.clearInterval(this.timer) }
}

class MfaQr extends Controller<HTMLCanvasElement> {
  static values = { uri: String }
  declare uriValue: string
  connect() { void QRCode.toCanvas(this.element, this.uriValue, { width: 160 }).catch(() => { this.element.hidden = true }) }
}

class RuleAction extends Controller {
  connect() { this.sync() }
  sync() {
    const kind = this.element.querySelector<HTMLSelectElement>('select[name^="action_kind_"]')?.value
    for (const section of this.element.querySelectorAll<HTMLElement>('[data-rule-for]')) {
      const active = section.dataset.ruleFor === kind
      section.hidden = !active
      section.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select').forEach((field) => {
        field.disabled = !active
      })
    }
  }
}

app.register('csv-upload', CsvUpload)
app.register('avatar-upload', AvatarUpload)
app.register('refresh-page', RefreshPage)
app.register('mfa-qr', MfaQr)
app.register('rule-action', RuleAction)
