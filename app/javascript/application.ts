import { Application, Controller } from '@hotwired/stimulus'
import * as Turbo from '@hotwired/turbo'
import AppLayout from './controllers/app_layout_controller'
import Theme from './controllers/theme_controller'
import Onboarding from './controllers/onboarding_controller.js'
import ProfileImagePreview from './controllers/profile_image_preview_controller.js'
import AutoSubmitForm from './controllers/auto_submit_form_controller'
import Clipboard from './controllers/clipboard_controller.js'
import Category from './controllers/category_controller.js'
import BudgetForm from './controllers/budget_form_controller.js'
import ColorAvatar from './controllers/color_avatar_controller.js'
import MoneyField from './controllers/money_field_controller.js'
import MobileCellInteraction from './controllers/mobile_cell_interaction_controller.js'
import TransferMatch from './controllers/transfer_match_controller.js'
import BulkSelect from './controllers/bulk_select_controller'
import Hotkey from './controllers/hotkey_controller'
import PreserveScroll from './controllers/preserve_scroll_controller.js'
import ScrollOnConnect from './controllers/scroll_on_connect_controller.js'
import ListKeyboardNavigation from './controllers/list_keyboard_navigation_controller.js'
import ListFilter from './controllers/list_filter_controller.js'
import LedgerUpdates from './controllers/ledger_updates_controller'
import SecurityPicker from './controllers/security_picker_controller'
import RulesForm from './controllers/rules_controller.js'
import RuleConditions from './controllers/rule/conditions_controller.js'
import RuleActions from './controllers/rule/actions_controller.js'
import Chart from './controllers/time_series_chart_controller'
import Sankey from './controllers/sankey_chart_controller'
import Donut from './controllers/donut_chart_controller'
import Tabs from '../components/DS/tabs_controller'
import Dialog from '../components/DS/dialog_controller'
import Menu from '../components/DS/menu_controller'
import Tooltip from '../components/DS/tooltip_controller.js'
import ConfirmDialog from './controllers/confirm_dialog_controller'
import { parseImportCsv, type CsvCell } from '../models/import/csv'
import QRCode from 'qrcode'
import '../assets/tailwind/worker.css'

const app = Application.start()

Object.defineProperty(window, 'Turbo', { value: Turbo, configurable: true })
Turbo.StreamActions.redirect = function () {
  const target = this.target
  const frame = this.getAttribute('data-turbo-frame')
  const visit = Turbo.visit as unknown as (location:string, options?:{frame:string})=>void
  if (target) visit(target,frame?{frame}:undefined)
}
Turbo.StreamActions.update_budget_limit = function () {
  const input = document.getElementById(this.target)
  const max = this.getAttribute('data-max')
  if (input instanceof HTMLInputElement && max!==null) input.max = max
}

class WorkerAppLayout extends AppLayout {
  static values = { userId: String }
}

app.register('app-layout', WorkerAppLayout)
app.register('ledger-updates', LedgerUpdates)
app.register('list-filter', ListFilter)
app.register('rules', RulesForm)
app.register('rule--conditions', RuleConditions)
app.register('rule--actions', RuleActions)
app.register('theme', Theme)
app.register('onboarding', Onboarding)
app.register('profile-image-preview', ProfileImagePreview)
app.register('auto-submit-form', AutoSubmitForm)
app.register('clipboard', Clipboard)
app.register('category', Category)
app.register('color-avatar', ColorAvatar)
app.register('money-field', MoneyField)
app.register('mobile-cell-interaction', MobileCellInteraction)
app.register('transfer-match', TransferMatch)

class ImportClean extends Controller {
  static targets = ['status']
  static values = { url:String }
  declare statusTarget: HTMLElement & { reload(): unknown }
  declare urlValue: string

  refreshStatus(event: Event) {
    if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-import-row-cell')) return
    if (this.statusTarget.getAttribute('src') === this.urlValue) this.statusTarget.reload()
    else this.statusTarget.setAttribute('src',this.urlValue)
  }
}

app.register('import-clean', ImportClean)

class AccountPage extends Controller {
  static values = { id:String }
  declare idValue: string

  async refresh(event: CustomEvent<{success:boolean}>) {
    const target = document.getElementById(this.idValue)
    if (!event.detail.success || !target) return
    const url = window.location.href
    try {
      const response = await fetch(url,{headers:{'Turbo-Frame':target.id},cache:'no-store'})
      if (!response.ok || response.redirected) return
      const html = await response.text()
      if (!target.isConnected || window.location.href!==url) return
      Turbo.renderStreamMessage(`<turbo-stream action="replace" target="${target.id}"><template>${html}</template></turbo-stream>`)
    } catch { /* The valuation stream already applied the saved entry. */ }
  }
}

app.register('account-page', AccountPage)
app.register('bulk-select', BulkSelect)
app.register('hotkey', Hotkey)
app.register('preserve-scroll', PreserveScroll)
app.register('scroll-on-connect', ScrollOnConnect)
app.register('list-keyboard-navigation', ListKeyboardNavigation)
app.register('time-series-chart', Chart)
app.register('sankey-chart', Sankey)
app.register('donut-chart', Donut)
app.register('DS--tabs', Tabs)
app.register('DS--dialog', Dialog)
app.register('DS--menu', Menu)
app.register('DS--tooltip', Tooltip)
app.register('confirm-dialog', ConfirmDialog)

app.register('budget-form',BudgetForm)

class TradeForm extends Controller<HTMLFormElement> {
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
app.register('security-picker',SecurityPicker)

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

class ImportConfiguration extends Controller<HTMLFormElement> {
  static targets = ['strategy','signed','custom','column','inflow','status']
  static values = { valuesUrl:String }
  declare strategyTarget: HTMLSelectElement
  declare signedTarget: HTMLFieldSetElement
  declare customTarget: HTMLFieldSetElement
  declare columnTarget: HTMLSelectElement
  declare inflowTarget: HTMLSelectElement
  declare statusTarget: HTMLElement
  declare valuesUrlValue: string
  private request?: AbortController
  private loadedColumn?: string

  connect() {
    if (this.inflowTarget.options.length > 1) this.loadedColumn = this.columnTarget.value
    this.strategyChanged()
  }

  disconnect() { this.request?.abort() }

  strategyChanged() {
    const custom = this.strategyTarget.value === 'custom_column'
    this.customTarget.hidden = this.customTarget.disabled = !custom
    this.signedTarget.hidden = this.signedTarget.disabled = custom
    if (!custom) {
      this.request?.abort()
      this.request = undefined
      this.inflowTarget.removeAttribute('aria-busy')
      return
    }
    if (this.columnTarget.value !== this.loadedColumn) void this.loadValues(this.inflowTarget.value)
  }

  columnChanged() { void this.loadValues('') }

  private async loadValues(selected: string) {
    this.request?.abort()
    this.request = undefined
    this.loadedColumn = undefined
    this.statusTarget.textContent = ''
    const column = this.columnTarget.value
    const select = this.inflowTarget
    select.replaceChildren(new Option(column ? 'Loading values…' : 'Select value',''))
    if (!column) {
      select.removeAttribute('aria-busy')
      return
    }
    const request = new AbortController()
    this.request = request
    select.setAttribute('aria-busy','true')
    const url = new URL(this.valuesUrlValue,window.location.href)
    url.searchParams.set('column',column)
    try {
      const { values } = await requestJson<{values:string[]}>(url.toString(),{signal:request.signal})
      if (request.signal.aborted) return
      select.replaceChildren(new Option(values.length ? 'Select value' : 'No values in this column',''),
        ...values.map((value)=>new Option(value,value,false,value===selected)))
      this.loadedColumn = column
    } catch (error) {
      if (request.signal.aborted) return
      select.replaceChildren(new Option('Select value',''))
      this.statusTarget.textContent = error instanceof Error ? error.message : 'Unable to load values for this column.'
    } finally {
      if (this.request === request) {
        this.request = undefined
        select.removeAttribute('aria-busy')
      }
    }
  }
}

app.register('import-configuration', ImportConfiguration)

function postJson<T>(path: string, data: unknown) {
  return requestJson<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
}

class CsvUpload extends Controller<HTMLFormElement> {
  static targets = ['status']
  declare statusTarget: HTMLElement

  async upload(event: SubmitEvent) {
    event.preventDefault()
    const button = event.submitter
    if (button instanceof HTMLButtonElement) button.disabled = true
    try {
      const values = new FormData(this.element)
      const uploaded = values.get('import[csv_file]') ?? values.get('csv_file')
      const file = uploaded instanceof File && uploaded.size ? uploaded : null
      const raw = file ? await file.text() : String(values.get('import[raw_file_str]') ?? values.get('raw_text') ?? '')
      if (!raw.trim()) throw new Error('Choose a CSV file or paste CSV data.')
      const separator = String(values.get('import[col_sep]') ?? values.get('col_sep') ?? ',')
      const {headers,rows,valid} = parseImportCsv(raw,separator)
      if (!valid) throw new Error('CSV must include headers and at least one valid row.')
      const existing = this.element.dataset.importId
      const filename = file?.name ?? 'import.csv'
      const { id } = existing ? { id: existing } : await postJson<{ id: string }>('/imports/drafts', { kind: values.get('kind'), filename, headers })
      const accountId = values.get('import[account_id]')
      const { uploadId } = await requestJson<{ uploadId: string }>(`/imports/${id}/upload`, { method:'PUT', headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify({ filename,headers,separator,expectedRows:rows.length,accountId:accountId ?? undefined,preserveEmptyCells:true }) })
      for (let offset = 0; offset < rows.length;) {
        const batch: CsvCell[][] = []
        let bytes = 0
        while (batch.length < 25 && offset + batch.length < rows.length) {
          const row = rows[offset + batch.length]
          const size = new Blob([JSON.stringify(row)]).size
          if (batch.length && bytes + size > 80_000) break
          batch.push(row)
          bytes += size
        }
        await postJson(`/imports/${id}/rows`, { start: offset + 1, rows: batch, uploadId })
        offset += batch.length
        this.statusTarget.textContent = `Saved ${offset.toLocaleString('en-US')} / ${rows.length.toLocaleString('en-US')} rows.`
      }
      window.location.assign(`/imports/${id}/configuration?template_hint=true&notice=CSV+uploaded+successfully.`)
    } catch (error) {
      this.statusTarget.textContent = error instanceof Error ? error.message : 'Unable to read the CSV file.'
      if (button instanceof HTMLButtonElement) button.disabled = false
    }
  }
}

async function resizedAvatar(file:File) {
  if (file.size>10_000_000) throw new Error('Image must be smaller than 10 MB.')
  const image = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const size = Math.min(image.width,image.height)
  canvas.getContext('2d')?.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,256,256)
  image.close()
  const blob = await new Promise<Blob|null>((resolve)=>canvas.toBlob(resolve,'image/webp',0.85))
  if (!blob) throw new Error('Unable to process the image.')
  return blob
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
      const blob = await resizedAvatar(file)
      await requestJson('/settings/avatar', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type } })
      window.location.reload()
    } catch (error) {
      this.statusTarget.textContent = error instanceof Error ? error.message : 'Unable to save the image.'
      button.disabled = false
    }
  }
}

class OnboardingAvatar extends Controller<HTMLFormElement> {
  static targets = ['status']
  declare statusTarget: HTMLElement
  private preparing = false
  private ready = false

  async prepare(event:SubmitEvent) {
    const input = this.element.elements.namedItem('user[profile_image]')
    if (!(input instanceof HTMLInputElement) || this.ready) return
    const file = input.files?.[0]
    if (!file) return
    event.preventDefault()
    if (this.preparing) return
    this.preparing = true
    const button = event.submitter instanceof HTMLButtonElement ? event.submitter : undefined
    if (button) button.disabled = true
    this.statusTarget.textContent = ''
    try {
      const blob = await resizedAvatar(file)
      if (input.files?.[0]!==file) return
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob],'profile-photo',{type:blob.type}))
      input.files = transfer.files
      this.ready = true
      if (button) button.disabled = false
      this.element.requestSubmit(button)
    } catch (error) {
      this.statusTarget.textContent = error instanceof Error ? error.message : 'Unable to process the image.'
    } finally {
      this.preparing = false
      this.ready = false
      if (button) button.disabled = false
    }
  }
}

class RefreshPage extends Controller {
  static values = {url:String,frame:Boolean,interval:{type:Number,default:2000}}
  declare urlValue: string
  declare frameValue: boolean
  declare intervalValue: number
  timer?: number

  connect() {
    this.timer = window.setInterval(async () => {
      if (this.frameValue) {
        const frame = this.element.closest<Turbo.FrameElement>('turbo-frame')
        if (frame&&!frame.hasAttribute('busy')) {
          if (frame.src) void frame.reload()
          else frame.src = this.urlValue
        }
        return
      }
      try {
        const { active } = await requestJson<{ active: boolean }>(this.urlValue)
        if (!active) window.location.reload()
      } catch { if (this.timer) window.clearInterval(this.timer) }
    }, this.intervalValue)
  }

  disconnect() { if (this.timer) window.clearInterval(this.timer) }
}

class MfaQr extends Controller<HTMLCanvasElement> {
  static values = { uri: String }
  declare uriValue: string
  connect() { void QRCode.toCanvas(this.element, this.uriValue, { width: 160 }).catch(() => { this.element.hidden = true }) }
}

app.register('csv-upload', CsvUpload)
app.register('avatar-upload', AvatarUpload)
app.register('onboarding-avatar', OnboardingAvatar)
app.register('refresh-page', RefreshPage)
app.register('mfa-qr', MfaQr)
