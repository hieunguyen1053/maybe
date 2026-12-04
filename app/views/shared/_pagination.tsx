import { Icon } from '../../components/DS/buttonish'

type PageInfo = { page: number; per_page: number; total_pages: number }

function pageSeries(current: number, last: number) {
  if (last <= 7) return Array.from({ length:last }, (_, index) => index + 1)
  const start = Math.min(Math.max(current - 1, 2), last - 4)
  const end = Math.max(Math.min(current + 1, last - 1), 5)
  return [1, ...(start > 2 ? ['gap-start'] : []), ...Array.from({ length:end - start + 1 }, (_, index) => index + start),
    ...(end < last - 1 ? ['gap-end'] : []), last]
}

export function Pagination({ info, path, params }: { info: PageInfo; path: string; params: URLSearchParams }) {
  const pageUrl = (page: number) => {
    const target = new URLSearchParams(params)
    target.set('page', String(page))
    return `${path}?${target}`
  }
  const options = [...new Set([10, 20, 30, 50, info.per_page])].sort((a, b) => a - b)
  return <nav class="flex w-full items-center justify-between" aria-label="Pagination">
    <div class="flex items-center gap-1">
      {info.page > 1 ? <a class="inline-flex items-center p-2" href={pageUrl(info.page - 1)} aria-label="Previous" data-turbo-frame="_top">
        <Icon name="chevron-left" /></a> : <span class="inline-flex items-center p-2" aria-disabled="true"><Icon name="chevron-left" /></span>}
      <div class="rounded-xl bg-container-inset p-1">
        {pageSeries(info.page, info.total_pages).map((page) => typeof page === 'number'
          ? <a href={pageUrl(page)} data-turbo-frame="_top" aria-current={page === info.page ? 'page' : undefined}
            class={`inline-flex rounded-md px-2 py-1 text-sm font-medium ${page === info.page
              ? 'border border-secondary bg-container text-primary shadow-xs' : 'text-secondary'}`}>{page}</a>
          : <span class="inline-flex px-2 py-1 text-sm text-secondary">...</span>)}
      </div>
      {info.page < info.total_pages ? <a class="inline-flex items-center p-2" href={pageUrl(info.page + 1)} aria-label="Next" data-turbo-frame="_top">
        <Icon name="chevron-right" /></a> : <span class="inline-flex items-center p-2" aria-disabled="true"><Icon name="chevron-right" /></span>}
    </div>
    <form method="get" action={path} data-controller="auto-submit-form" data-turbo-frame="_top">
      {[...params].filter(([name]) => name !== 'per_page').map(([name, value]) => <input type="hidden" name={name} value={value} />)}
      <select name="per_page" aria-label="Rows per page" data-auto-submit-form-target="auto" data-autosubmit-trigger-event="change"
        class="rounded-lg border border-secondary bg-container-inset py-1.5 pr-8 text-sm font-medium text-primary">
        {options.map((value) => <option value={value} selected={info.per_page === value}>{value}</option>)}
      </select>
    </form>
  </nav>
}
