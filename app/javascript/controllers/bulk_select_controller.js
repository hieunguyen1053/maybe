import { Controller } from "@hotwired/stimulus";

// Connects to data-controller="bulk-select"
export default class extends Controller {
  static targets = [
    "row",
    "group",
    "page",
    "selectionBar",
    "selectionBarText",
    "bulkEditDrawerHeader",
  ];
  static values = {
    singularLabel: String,
    pluralLabel: String,
    selectedIds: { type: Array, default: [] },
  };

  connect() {
    document.addEventListener("turbo:load", this._updateView);

    this._updateView();
  }

  disconnect() {
    document.removeEventListener("turbo:load", this._updateView);
  }

  bulkEditDrawerHeaderTargetConnected(element) {
    const headingTextEl = element.querySelector("h2") ?? element;
    headingTextEl.innerText = `Edit ${
      this.selectedIdsValue.length
    } ${this._pluralizedResourceName()}`;
  }

  submitBulkRequest(e) {
    const form = e.currentTarget.closest("form");
    const scope = e.params.scope;
    const ids = this._visibleSelection();
    if (!form || !ids.length) return;
    this._addHiddenFormInputsForSelectedIds(
      form,
      `${scope}[entry_ids][]`,
      ids,
    );
    form.requestSubmit();
  }

  togglePageSelection(e) {
    if (e.target.checked) {
      this._selectAll();
    } else {
      this.deselectAll();
    }
  }

  toggleGroupSelection(e) {
    const group = this.groupTargets.find((group) => group.contains(e.target));
    if (!group) return;
    const ids = new Set(this.selectedIdsValue);
    this._rowsForGroup(group).forEach((row) => {
      if (e.target.checked) {
        ids.add(row.dataset.id);
      } else {
        ids.delete(row.dataset.id);
      }
    });
    this.selectedIdsValue = [...ids];
  }

  toggleRowSelection(e) {
    if (e.target.checked) {
      this._addToSelection(e.target.dataset.id);
    } else {
      this._removeFromSelection(e.target.dataset.id);
    }
  }

  deselectAll() {
    this.selectedIdsValue = [];
  }

  selectedIdsValueChanged() {
    this._updateView();
  }

  rowTargetConnected() {
    this._scheduleRowUpdate();
  }

  rowTargetDisconnected() {
    this._scheduleRowUpdate();
  }

  _scheduleRowUpdate() {
    if (this.rowUpdateQueued) return;
    this.rowUpdateQueued = true;
    queueMicrotask(() => {
      this.rowUpdateQueued = false;
      if (this.element.isConnected) this._updateView();
    });
  }

  _addHiddenFormInputsForSelectedIds(form, paramName, transactionIds) {
    this._resetFormInputs(form, paramName);

    transactionIds.forEach((id) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = paramName;
      input.value = id;
      form.appendChild(input);
    });
  }

  _resetFormInputs(form, paramName) {
    const existingInputs = form.querySelectorAll(`input[name='${paramName}']`);
    existingInputs.forEach((input) => input.remove());
  }

  _rowsForGroup(group) {
    return this.rowTargets.filter(
      (row) => group.contains(row) && !row.disabled,
    );
  }

  _addToSelection(idToAdd) {
    this.selectedIdsValue = Array.from(
      new Set([...this.selectedIdsValue, idToAdd]),
    );
  }

  _removeFromSelection(idToRemove) {
    this.selectedIdsValue = this.selectedIdsValue.filter(
      (id) => id !== idToRemove,
    );
  }

  _selectAll() {
    this.selectedIdsValue = this.rowTargets
      .filter((t) => !t.disabled)
      .map((t) => t.dataset.id);
  }

  _visibleSelection() {
    const available = new Set(this.rowTargets.filter((row) => !row.disabled).map((row) => row.dataset.id));
    return this.selectedIdsValue.filter((id) => available.has(id));
  }

  _updateView = () => {
    const selected = this._visibleSelection();
    if (selected.length !== this.selectedIdsValue.length) this.selectedIdsValue = selected;
    this._updateSelectionBar();
    const selectedIds = new Set(selected);
    const rows = this.rowTargets;
    this._updateGroups(selectedIds);
    const eligible = rows.filter((row) => !row.disabled);
    this.pageTargets.forEach((checkbox) => this._updateCheckbox(checkbox, eligible, selectedIds));
    rows.forEach((row) => { row.checked = !row.disabled && selectedIds.has(row.dataset.id); });
    if (this.hasBulkEditDrawerHeaderTarget) this.bulkEditDrawerHeaderTargetConnected(this.bulkEditDrawerHeaderTarget);
  };

  _updateSelectionBar() {
    const count = this.selectedIdsValue.length;
    this.selectionBarTextTarget.innerText = `${count} ${this._pluralizedResourceName()} selected`;
    this.selectionBarTarget.classList.toggle("hidden", count === 0);
    this.selectionBarTarget.querySelector("input[type='checkbox']").checked =
      count > 0;
  }

  _pluralizedResourceName() {
    if (this.selectedIdsValue.length === 1) {
      return this.singularLabelValue;
    }

    return this.pluralLabelValue;
  }

  _updateGroups(selectedIds) {
    this.groupTargets.forEach((group) => {
      const checkbox = group.querySelector('input[data-action~="bulk-select#toggleGroupSelection"]');
      if (checkbox) this._updateCheckbox(checkbox, this._rowsForGroup(group), selectedIds);
    });
  }

  _updateCheckbox(checkbox, rows, selectedIds) {
    const count = rows.filter((row) => selectedIds.has(row.dataset.id)).length;
    checkbox.checked = count > 0 && count === rows.length;
    checkbox.indeterminate = count > 0 && count < rows.length;
  }
}
