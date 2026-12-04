export type RuleChoice = readonly [label:string,value:string]

export function RuleSelect({name,label,options,value,attributes}: {
  name:string;label:string;options:ReadonlyArray<RuleChoice>;value?:string|null;attributes?:Record<string,string>
}) {
  return <select name={name} aria-label={label} class="form-field__input min-w-0" {...attributes}>
    {!options.length && <option value="">(none)</option>}
    {options.map(([text,id])=><option value={id} selected={id===value}>{text}</option>)}
  </select>
}
