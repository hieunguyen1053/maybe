declare module '@hotwired/turbo' {
  export function visit(location: string): void
  export const StreamActions: Record<string, (this: { target: string }) => void>
  export const config: {
    forms: { confirm: (message: string, formElement: HTMLFormElement, submitter?: HTMLElement) => boolean | Promise<boolean> }
  }
}
