import { Controller } from "@hotwired/stimulus";
import Decimal from "decimal.js";
import { CurrenciesService } from "../services/currencies_service.js";

// Connects to data-controller="money-field"
// when currency select change, update the input value with the correct placeholder and step
export default class extends Controller {
  static targets = ["amount", "currency", "symbol"];

  handleCurrencyChange(e) {
    const selectedCurrency = e.target.value;
    this.updateAmount(selectedCurrency);
  }

  async updateAmount(code) {
    try {
      const currency = await new CurrenciesService().get(code);
      if (!this.element.isConnected || this.currencyTarget.value !== code || !currency.step) return;

      this.amountTarget.step = currency.step;
      if (this.amountTarget.type === "number" && this.amountTarget.value) {
        this.amountTarget.value = new Decimal(this.amountTarget.value).toFixed(
          currency.default_precision,
          Decimal.ROUND_HALF_UP,
        );
      }
      this.symbolTarget.textContent = currency.symbol;
      if (this.amountTarget.dataset.autoSubmitFormTarget === "auto") {
        this.amountTarget.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } catch {
      // Keep the draft available if currency details could not be loaded.
    }
  }
}
