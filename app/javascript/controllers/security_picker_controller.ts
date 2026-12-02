import { Controller } from '@hotwired/stimulus'

type Security = { id:string; ticker:string; exchange:string; name:string }

export default class extends Controller<HTMLElement> {
  static targets = ['input','selection','results','exchange','status']
  static values = { url:String }
  declare inputTarget: HTMLInputElement
  declare selectionTarget: HTMLInputElement
  declare resultsTarget: HTMLUListElement
  declare exchangeTarget: HTMLElement
  declare statusTarget: HTMLElement
  declare urlValue: string
  private options:Security[] = []
  private active = -1
  private timer?:number
  private request?:AbortController

  disconnect() { this.cancelSearch() }

  focus() {
    if (!this.selectionTarget.value) this.scheduleSearch(0)
  }

  search() {
    if (this.selectionTarget.value) {
      this.selectionTarget.value = ''
      this.exchangeTarget.hidden = false
    }
    this.closeResults()
    this.scheduleSearch(140)
  }

  blur(event:FocusEvent) {
    if (!(event.relatedTarget instanceof Node) || !this.element.contains(event.relatedTarget)) {
      this.cancelSearch()
      this.closeResults()
    }
  }

  keepFocus(event:PointerEvent) { event.preventDefault() }

  choose(event:MouseEvent) {
    const option = event.target instanceof Element ? event.target.closest<HTMLElement>('[role=option]') : null
    if (option) this.select(Number(option.dataset.index))
  }

  navigate(event:KeyboardEvent) {
    const open = !this.resultsTarget.hidden
    if (event.key==='Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      this.cancelSearch()
      this.closeResults()
    } else if (event.key==='Enter' && open && this.active>=0) {
      event.preventDefault()
      this.select(this.active)
    } else if (event.key==='ArrowDown'||event.key==='ArrowUp') {
      event.preventDefault()
      if (!open) this.scheduleSearch(0)
      else {
        const direction = event.key==='ArrowDown'?1:-1
        this.highlight(this.active<0 && direction<0?this.options.length-1:
          (this.active+direction+this.options.length)%this.options.length)
      }
    }
  }

  private scheduleSearch(delay:number) {
    this.cancelSearch()
    this.timer = window.setTimeout(()=>void this.load(),delay)
  }

  private cancelSearch() {
    window.clearTimeout(this.timer)
    this.request?.abort()
    this.request = undefined
  }

  private async load() {
    const request = new AbortController()
    this.request = request
    const url = new URL(this.urlValue,window.location.origin)
    url.searchParams.set('q',this.inputTarget.value.trim())
    try {
      const response = await fetch(url,{headers:{Accept:'application/json'},signal:request.signal})
      if (!response.ok||response.redirected) return
      const {securities} = await response.json() as {securities:Security[]}
      if (request.signal.aborted||this.selectionTarget.value) return
      this.options = securities
      this.active = -1
      this.resultsTarget.replaceChildren(...securities.map(({ticker,exchange,name},index)=>{
        const item = document.createElement('li')
        item.id = `trade-security-option-${index}`
        item.setAttribute('role','option')
        item.setAttribute('aria-selected','false')
        item.dataset.index = String(index)
        item.className = 'cursor-pointer px-3 py-2 text-sm hover:bg-surface-hover aria-selected:bg-container-inset'
        item.textContent = [...new Set([ticker,name,exchange].filter(Boolean))].join(' · ')
        return item
      }))
      this.resultsTarget.hidden = !securities.length
      this.inputTarget.setAttribute('aria-expanded',String(securities.length>0))
      this.statusTarget.textContent = securities.length?`${securities.length} local securities available.`:
        'No local securities found. Enter a ticker to add it manually.'
    } catch { /* Manual ticker entry is available if the lookup fails. */ }
    finally { if (this.request===request) this.request = undefined }
  }

  private highlight(index:number) {
    this.active = index
    const option = this.resultsTarget.children[index]
    for (const item of this.resultsTarget.children) item.setAttribute('aria-selected',String(item===option))
    this.inputTarget.setAttribute('aria-activedescendant',option.id)
    option.scrollIntoView({block:'nearest'})
  }

  private select(index:number) {
    const option = this.options[index]
    if (!option) return
    this.inputTarget.value = option.ticker
    this.selectionTarget.value = option.id
    this.exchangeTarget.hidden = true
    this.statusTarget.textContent = `${option.ticker} selected.`
    this.cancelSearch()
    this.closeResults()
  }

  private closeResults() {
    this.options = []
    this.active = -1
    this.resultsTarget.hidden = true
    this.inputTarget.setAttribute('aria-expanded','false')
    this.inputTarget.removeAttribute('aria-activedescendant')
  }
}
