declare module '@hotwired/turbo' {
  export class FrameElement extends HTMLElement {
    src:string
    reload():Promise<void>
  }
  export function visit(location: string): void
  export function renderStreamMessage(message: string): void
  export function morphElements(current:Element,updated:Element,options?:{ignoreActiveValue?:boolean;
    callbacks?:{beforeNodeMorphed:(current:Node,updated:Node)=>boolean}}):void
  export const StreamActions: Record<string, (this: HTMLElement & { target: string }) => void>
  export const config: {
    forms: { confirm: (message: string, formElement: HTMLFormElement, submitter?: HTMLElement) => boolean | Promise<boolean> }
  }
}
