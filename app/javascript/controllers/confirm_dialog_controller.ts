import { Controller } from '@hotwired/stimulus'

type ConfirmData = {
  title?: string
  body?: string
  confirmText?: string
  variant?: string
}

export default class extends Controller<HTMLDialogElement> {
  static targets = ['title', 'subtitle', 'confirmButton']

  declare titleTarget: HTMLElement
  declare subtitleTarget: HTMLElement
  declare confirmButtonTargets: HTMLButtonElement[]

  handleConfirm(rawData: string) {
    let data: ConfirmData
    try {
      data = JSON.parse(rawData) as ConfirmData
    } catch {
      data = { title: rawData }
    }

    const variant = data.variant ?? 'primary'
    for (const button of this.confirmButtonTargets) {
      button.hidden = button.dataset.variant !== variant
      button.textContent = data.confirmText ?? 'Confirm'
    }
    this.titleTarget.textContent = data.title ?? 'Are you sure?'
    this.subtitleTarget.textContent = data.body ?? 'This action cannot be undone.'
    this.element.returnValue = ''
    this.element.showModal()

    return new Promise<boolean>((resolve) => {
      this.element.addEventListener('close', () => resolve(this.element.returnValue === 'confirm'), { once: true })
    })
  }
}
