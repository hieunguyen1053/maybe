import { Buttonish, Dialog, Icon } from '../../components/DS/buttonish'

export function NewFamilyExport() {
  return <Dialog title="Export your data" subtitle="Download all your financial data">
    <div class="space-y-4">
      <div class="bg-container-inset rounded-lg p-4 space-y-3">
        <h3 class="font-medium text-primary">What's included</h3>
        <ul class="space-y-2 text-sm text-secondary">
          {['All accounts and balances','Transaction history','Investment trades','Categories and tags'].map((item)=><li class="flex items-center gap-2">
            <span class="text-success"><Icon name="check" size="sm" color="current" /></span>{item}</li>)}
        </ul>
      </div>
      <p class="bg-warning/10 rounded-lg p-3 text-sm text-primary">You can import accounts, transactions with categories and tags, and trades from the CSV files. The remaining data is for your records.</p>
      <form method="post" action="/family_exports" class="flex gap-3" data-turbo-frame="_top">
        <Buttonish variant="outline" action="DS--dialog#close" classes="flex-1 justify-center">Cancel</Buttonish>
        <Buttonish type="submit" classes="flex-1 justify-center">Export data</Buttonish>
      </form>
    </div>
  </Dialog>
}
