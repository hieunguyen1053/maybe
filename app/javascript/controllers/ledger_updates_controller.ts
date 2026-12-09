import { Controller } from '@hotwired/stimulus'
import { FrameElement, morphElements, visit } from '@hotwired/turbo'

const regions = ['[data-ledger-updates-content]', '[data-ledger-updates-panel]', '#account-sidebar-tabs', '#mobile-account-sidebar-tabs']

export default class extends Controller<HTMLElement> {
  static values = { revision:Number }
  declare revisionValue: number
  private enabled = false
  private socket?: WebSocket
  private reconnectTimer?: number
  private refreshTimer?: number
  private refreshRequest?: AbortController
  private retryDelay = 1_000
  private pendingRevision = 0

  connect() {
    this.enabled = true
    this.pendingRevision = this.revisionValue
    this.openSocket()
  }

  disconnect() {
    this.enabled = false
    window.clearTimeout(this.reconnectTimer)
    window.clearTimeout(this.refreshTimer)
    this.reconnectTimer = this.refreshTimer = undefined
    this.refreshRequest?.abort()
    this.refreshRequest = undefined
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }

  private openSocket() {
    const endpoint = new URL('/ledger_updates',window.location.href)
    endpoint.protocol = endpoint.protocol==='https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(endpoint)
    this.socket = socket

    socket.addEventListener('open',()=>{ this.retryDelay = 1_000 })
    socket.addEventListener('message',(event)=>{
      if (socket!==this.socket || typeof event.data!=='string' || !/^\d+$/.test(event.data)) return
      const revision = Number(event.data)
      if (!Number.isSafeInteger(revision) || revision<=this.pendingRevision) return
      this.pendingRevision = revision
      this.scheduleRefresh()
    })
    socket.addEventListener('close',(event)=>{
      if (socket!==this.socket || !this.enabled) return
      this.socket = undefined
      if (event.code===4001) return this.disconnect()
      this.reconnectTimer = window.setTimeout(()=>this.openSocket(),this.retryDelay)
      this.retryDelay = Math.min(this.retryDelay*2,30_000)
    })
  }

  private scheduleRefresh(delay=120) {
    if (!this.enabled || this.refreshTimer!==undefined || this.refreshRequest || this.pendingRevision<=this.revisionValue) return
    this.refreshTimer = window.setTimeout(()=>void this.refreshPage(),delay)
  }

  private async refreshPage() {
    this.refreshTimer = undefined
    const url = window.location.href
    const request = new AbortController()
    this.refreshRequest = request
    let delay = 1_000
    try {
      const response = await fetch(url,{cache:'no-store',signal:request.signal})
      if (request.signal.aborted || window.location.href!==url) return
      if (response.redirected) return this.disconnect()
      if (response.status===404 && /^\/accounts\/[^/]+$/.test(window.location.pathname)) {
        this.disconnect()
        return visit('/accounts')
      }
      if (!response.ok) return

      const incoming = new DOMParser().parseFromString(await response.text(),'text/html')
      if (request.signal.aborted || window.location.href!==url) return
      const layout = incoming.querySelector<HTMLElement>('[data-ledger-updates-revision-value]')
      if (!layout || layout.dataset.appLayoutUserIdValue!==this.element.dataset.appLayoutUserIdValue) return this.disconnect()
      const revision = Number(layout.dataset.ledgerUpdatesRevisionValue)
      if (!Number.isSafeInteger(revision) || revision<this.pendingRevision) return

      const reloaded:Promise<void>[] = []
      for (const selector of regions) {
        const existing = this.element.querySelector(selector)
        const updated = layout.querySelector(selector)
        if (existing && updated) morphElements(existing,updated,{ignoreActiveValue:true,callbacks:{
          beforeNodeMorphed:(current,replacement)=>{
            if (!(current instanceof FrameElement) || !(replacement instanceof Element) || current.id!==replacement.id ||
              current.getAttribute('refresh')!=='morph' || !current.src || current.getAttribute('src')!==replacement.getAttribute('src')) return true
            reloaded.push(current.reload())
            return false
          },
        }})
      }
      await Promise.allSettled(reloaded)
      this.revisionValue = revision
      this.pendingRevision = Math.max(this.pendingRevision,revision)
      delay = 120
    } catch { /* Retry the refresh after a transient connection error. */ }
    finally {
      if (this.refreshRequest===request) this.refreshRequest = undefined
      this.scheduleRefresh(delay)
    }
  }
}
