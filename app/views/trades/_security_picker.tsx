import type { Security } from '../../models/ledger'
import { Field } from '../layouts/application'

export function TradeSecurityPicker({security,ticker,exchange}:{security:Security|null;ticker?:string;exchange?:string}) {
  return <div class="space-y-2" data-controller="security-picker" data-security-picker-url-value="/securities"
    data-action="focusout->security-picker#blur">
    <div class="relative">
      <label class="grid gap-1.5"><span class="text-sm font-medium">Ticker symbol</span>
        <input type="text" role="combobox" aria-autocomplete="list" aria-controls="trade-security-results" aria-expanded="false"
          autocomplete="off" name="model[manual_ticker]" value={security?.ticker??ticker} placeholder="Search or enter a ticker" required
          class="form-field__input" data-security-picker-target="input" data-action="focus->security-picker#focus input->security-picker#search keydown->security-picker#navigate" />
      </label>
      <input type="hidden" name="security_id" value={security?.id??''} data-security-picker-target="selection" />
      <ul id="trade-security-results" role="listbox" hidden aria-label="Local securities"
        class="absolute z-10 mt-1 w-full max-h-56 overflow-y-auto rounded-lg border border-secondary bg-container shadow-border-xs"
        data-security-picker-target="results" data-action="pointerdown->security-picker#keepFocus click->security-picker#choose" />
      <p class="sr-only" role="status" data-security-picker-target="status"></p>
    </div>
    <div hidden={Boolean(security)} data-security-picker-target="exchange">
      <Field name="model[exchange]" label="Exchange (optional)" placeholder="HOSE or XSTC" value={exchange} />
    </div>
  </div>
}
