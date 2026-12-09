import type { JSX } from 'hono/jsx'

export function Toggle({id,name,label,input,checkedValue='1',uncheckedValue='0'}:{
  id:string;name?:string;label:string;input?:JSX.IntrinsicElements['input'];checkedValue?:string;uncheckedValue?:string
}) {
  return <div class="relative inline-block select-none shrink-0">
    {name&&<input type="hidden" name={name} value={uncheckedValue} />}
    <input {...input} id={id} name={name} type="checkbox" role="switch" aria-label={label} class="sr-only peer" value={checkedValue} />
    <label for={id} class="block w-9 h-5 cursor-pointer rounded-full bg-gray-100 theme-dark:bg-gray-700 transition-colors duration-300
      after:block after:bg-white after:absolute after:rounded-full after:top-0.5 after:left-0.5 after:w-4 after:h-4
      after:transition-transform after:duration-300 after:ease-in-out peer-checked:bg-green-600 peer-checked:after:translate-x-4
      peer-focus-visible:ring-2 peer-disabled:opacity-70 peer-disabled:cursor-not-allowed" />
  </div>
}
