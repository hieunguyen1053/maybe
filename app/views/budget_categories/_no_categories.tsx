import { Buttonish } from '../../components/DS/buttonish'

export function NoBudgetCategories() {
  return <div class="flex justify-center items-center">
    <div class="flex flex-col items-center text-center max-w-[500px]">
      <h2 class="text-lg text-primary font-medium">Oops!</h2>
      <p class="text-secondary text-sm max-w-sm mx-auto mb-4">You have not created or assigned any expense categories to your transactions yet.</p>
      <div class="flex flex-wrap items-center justify-center gap-2">
        <form method="post" action="/categories/bootstrap">
          <Buttonish type="submit">Use defaults (recommended)</Buttonish>
        </form>
        <Buttonish variant="outline" icon="plus" href="/categories/new" frame="modal">New category</Buttonish>
      </div>
    </div>
  </div>
}
