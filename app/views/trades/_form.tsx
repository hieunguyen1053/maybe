import { Buttonish, Dialog } from '../../components/DS/buttonish'
import type { Account, Security } from '../../models/ledger'
import { currencyOptions } from '../../../lib/money'
import { accountOptions, Empty, Field, MoneyField, Notice, Select } from '../layouts/application'

export const activityTypes = [
  { value:'buy', label:'Buy' }, { value:'sell', label:'Sell' }, { value:'deposit', label:'Deposit' },
  { value:'withdrawal', label:'Withdrawal' }, { value:'interest', label:'Interest' },
] as const
export type ActivityType = typeof activityTypes[number]['value']
export type TradeDraft = { type: ActivityType; currency: string; date: string; qty?: string; price?: string; amount?: string;
  security?: string; ticker?: string; exchange?: string; transferAccount?: string; accountId?: string }

export function TradeModal({ accounts, securities, account, model, error }: {
  accounts: Account[]; securities: Security[]; account?: Account; model: TradeDraft; error?: string
}) {
  const eligible = accounts.filter(({ type }) => type === 'investment' || type === 'crypto')
  const query = account ? `?account_id=${encodeURIComponent(account.id)}` : ''
  const isTrade = model.type === 'buy' || model.type === 'sell'
  const moneyName = isTrade ? 'model[price]' : 'model[amount]'
  const moneyLabel = isTrade ? 'Price per share' : 'Amount'
  const moneyValue = isTrade ? model.price : model.amount
  return <Dialog title="New transaction">
    {account || eligible.length ? <form method="post" action={`/trades${query}`} class="space-y-4" data-controller="trade-form">
      <Notice message={error} error />
      <section class="space-y-2">
        {!account && <Select name="account_id" label="Investment account" options={accountOptions(eligible)} selected={model.accountId}
          placeholder="Select an account" required data-action="change->trade-form#syncCurrency" />}
        <label class="grid gap-1.5"><span class="text-sm font-medium">Type</span><select class="form-field__input" name="model[type]"
          data-action="change->trade-form#changeType" data-trade-form-url-param={`/trades/new${query}`} data-trade-form-key-param="type">
          {activityTypes.map(({ value, label }) => <option value={value} selected={value === model.type}>{label}</option>)}
        </select></label>
        {isTrade && <>
          {securities.length > 0 && <Select name="security_id" label="Existing security" placeholder="Enter a ticker below"
            options={securities.map(({ id, ticker, exchange, name }) => ({ value:id, label:[ticker, exchange, name].filter(Boolean).join(' · ') }))}
            selected={model.security} data-action="change->trade-form#syncSecurity" />}
          <Field name="model[manual_ticker]" label="Ticker symbol" placeholder="VNM" value={model.ticker} required={!model.security}
            data-action="input->trade-form#syncSecurity" />
          <Field name="model[exchange]" label="Exchange (optional)" placeholder="HOSE or XSTC" value={model.exchange} />
        </>}
        <Field name="model[date]" label="Date" type="date" value={model.date} required />
        {isTrade && <Field name="model[qty]" label="Quantity" type={error ? 'text' : 'number'} value={model.qty}
          min={0.000000000000000001} step="any" inputMode="decimal" placeholder="10" required />}
        {error ? <div class="grid grid-cols-[1fr_auto] items-end gap-2">
          <Field name={moneyName} label={moneyLabel} value={moneyValue} inputMode="decimal" required />
          <Select name="model[currency]" label="Currency" options={currencyOptions()} selected={model.currency} required />
        </div> : <MoneyField name={moneyName} currencyName="model[currency]" label={moneyLabel} currency={model.currency} value={moneyValue}
          min={isTrade ? 0 : undefined} required />}
        {(model.type === 'deposit' || model.type === 'withdrawal') && <Select name="model[transfer_account_id]" label="Transfer account (optional)"
          options={accounts.filter(({ id }) => id !== (account?.id ?? model.accountId)).map(({ id, name }) => ({ value:id, label:name }))}
          placeholder="Search account" selected={model.transferAccount} />}
      </section>
      <Buttonish type="submit" classes="w-full justify-center">Add transaction</Buttonish>
    </form> : <Empty>Create an investment or crypto account first.</Empty>}
  </Dialog>
}
