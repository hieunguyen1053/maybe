import { Controller } from "@hotwired/stimulus";

// Connects to data-controller="transfer-match"
export default class extends Controller {
  static targets = ["newSelect", "existingSelect"];

  update(event) {
    const createNew = event.target.value === "new";
    this.newSelectTarget.classList.toggle("hidden", !createNew);
    this.newSelectTarget.disabled = !createNew;
    this.existingSelectTarget.classList.toggle("hidden", createNew);
    this.existingSelectTarget.disabled = createNew;
  }
}
