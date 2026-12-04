const feedbackLinks = [
  {label:'Write a feature request',icon:'github',href:'https://github.com/maybe-finance/maybe/discussions/categories/feature-requests'},
  {label:'File a bug report',icon:'github',href:'https://github.com/maybe-finance/maybe/issues/new?assignees=&labels=bug&template=bug_report.md&title='},
  {label:'Discuss Maybe with others',icon:'discord',href:'https://link.maybe.co/discord'},
]

export function Feedback() {
  return <>
    <h1 class="text-primary text-3xl md:text-xl font-medium">Feedback</h1>
    <div class="bg-container shadow-border-xs rounded-xl p-4">
      <h2 class="text-lg font-medium text-primary mb-1">Leave feedback</h2>
      <p class="text-sm text-secondary mb-4">Let us know if you have any specific feedback. Feel free to include links to videos or screenshots.</p>
      <div class="flex flex-col md:flex-row gap-4">
        {feedbackLinks.map(({label,icon,href})=><a href={href} target="_blank" rel="noopener noreferrer"
          class="w-full md:w-1/3 flex flex-col items-center p-4 border border-alpha-black-25 rounded-xl hover:bg-container-hover">
          <img src={`/${icon}-icon.svg`} alt="" class="w-8 h-8 mb-2" />
          <span class="text-sm font-medium text-primary text-center">{label}</span>
        </a>)}
      </div>
    </div>
  </>
}
