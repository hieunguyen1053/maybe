export function importNavigation(id: string, current: string, withMap = true) {
  const steps = [['upload','Upload','/upload'], ['configuration','Configure','/configuration'], ['clean','Clean','/clean'],
    ...(withMap ? [['map','Map','/confirm']] : []), ['confirm','Confirm','']]
  return <nav class="flex flex-wrap gap-4 border-b border-tertiary pb-3 mb-4">
    {steps.map(([key,label,path]) =>
      <a class={current === key ? 'text-sm font-semibold' : 'text-sm text-secondary'} href={`/imports/${id}${path}`}
        aria-current={current === key ? 'step' : undefined}>{label}</a>)}
  </nav>
}
