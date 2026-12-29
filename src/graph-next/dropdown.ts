// Dropdown component ported from mhutchie/vscode-git-graph v1.4.6 (MIT),
// commit e56379d616f8b0b8ee075497948131c31639f6b1, web/dropdown.ts.
// Adds BranchDropdown: the same mhutchie DOM/CSS shell (current value, menu,
// filter input, no-results row) extended with Show All, multi-select branches
// and custom glob filtering, as required by the 1.30-level feature set.
// See THIRD_PARTY_NOTICES.md.

import type { BranchFilter, BranchInfo } from './types'
import { escapeHtml } from './helpers'

export interface DropdownOption {
  name: string
  value: string
  type?: string
}

export class Dropdown {
  protected doc: Document
  protected win: Window
  protected options: DropdownOption[] = []
  protected selectedOption = 0
  protected dropdownVisible = false
  protected changeCallback: (value: string) => void

  protected elem: HTMLElement
  protected currentValueElem: HTMLDivElement
  protected menuElem: HTMLDivElement
  protected optionsElem: HTMLDivElement
  protected noResultsElem: HTMLDivElement
  protected filterInput: HTMLInputElement

  constructor(
    doc: Document,
    win: Window,
    id: string,
    dropdownType: string,
    changeCallback: (value: string) => void
  ) {
    this.doc = doc
    this.win = win
    this.changeCallback = changeCallback
    const elem = doc.getElementById(id)
    if (!elem) throw new Error('Dropdown #' + id + ' was not found')
    this.elem = elem

    const filter = doc.createElement('div')
    filter.className = 'dropdownFilter'
    this.filterInput = doc.createElement('input')
    this.filterInput.className = 'dropdownFilterInput'
    this.filterInput.placeholder = 'Filter ' + dropdownType + '...'
    filter.appendChild(this.filterInput)
    this.menuElem = doc.createElement('div')
    this.menuElem.className = 'dropdownMenu'
    this.menuElem.appendChild(filter)
    this.optionsElem = doc.createElement('div')
    this.optionsElem.className = 'dropdownOptions'
    this.menuElem.appendChild(this.optionsElem)
    this.noResultsElem = doc.createElement('div')
    this.noResultsElem.className = 'dropdownNoResults'
    this.noResultsElem.textContent = 'No results found.'
    this.menuElem.appendChild(this.noResultsElem)
    this.currentValueElem = doc.createElement('div')
    this.currentValueElem.className = 'dropdownCurrentValue'
    this.elem.appendChild(this.currentValueElem)
    this.elem.appendChild(this.menuElem)

    doc.addEventListener(
      'click',
      (event) => {
        const target = event.target as HTMLElement | null
        if (!target) return
        if (target === this.currentValueElem) {
          this.toggle()
        } else if (target.closest && target.closest('[data-id]') && this.optionsElem.contains(target)) {
          const optionElem = target.closest('[data-id]') as HTMLElement
          const selectedOption = parseInt(optionElem.dataset.id as string, 10)
          if (this.selectedOption !== selectedOption) {
            this.close()
            this.selectedOption = selectedOption
            this.render()
            this.changeCallback(this.options[this.selectedOption].value)
          } else {
            this.close()
          }
        } else if (target.closest && target.closest('.dropdown') !== this.elem) {
          this.close()
        }
      },
      true
    )
    doc.addEventListener(
      'contextmenu',
      () => {
        this.close()
      },
      true
    )
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') this.close()
      },
      true
    )
    this.filterInput.addEventListener('input', () => this.filter())
    this.filterInput.addEventListener('keyup', () => this.filter())
  }

  public setOptions(options: DropdownOption[], selected: string): void {
    this.options = options
    let selectedOption = 0
    for (let i = 0; i < options.length; i++) {
      if (options[i].value === selected) selectedOption = i
    }
    this.selectedOption = selectedOption
    if (options.length <= 1) this.close()
    this.render()
  }

  public refresh(): void {
    if (this.options.length > 0) this.render()
  }

  public close(): void {
    this.elem.classList.remove('dropdownOpen')
    this.dropdownVisible = false
  }

  public open(): void {
    if (this.dropdownVisible) return
    this.dropdownVisible = true
    this.elem.classList.add('dropdownOpen')
    this.filterInput.value = ''
    this.filterInput.style.display = 'block'
    this.filter()
  }

  public toggle(): void {
    if (this.dropdownVisible) {
      this.close()
    } else {
      this.open()
      this.filterInput.focus()
    }
  }

  public isOpen(): boolean {
    return this.dropdownVisible
  }

  public getElement(): HTMLElement {
    return this.elem
  }

  protected render(): void {
    if (!this.options.length) {
      this.elem.classList.remove('loaded')
      return
    }
    this.elem.classList.add('loaded')
    this.currentValueElem.textContent = this.options[this.selectedOption]?.name ?? ''
    let html = ''
    for (let i = 0; i < this.options.length; i++) {
      html +=
        '<div class="dropdownOption' +
        (this.selectedOption === i ? ' selected' : '') +
        '" data-id="' +
        i +
        '">' +
        escapeHtml(this.options[i].name) +
        '</div>'
    }
    this.optionsElem.innerHTML = html
    this.filterInput.style.display = 'none'
    this.noResultsElem.style.display = 'none'
    this.menuElem.style.cssText = 'opacity:0; display:block;'
    const menuWidth = this.menuElem.offsetWidth || 180
    this.currentValueElem.style.width = Math.max(menuWidth + 12, 130) + 'px'
    this.menuElem.style.cssText = 'right:0; overflow-y:auto; max-height:294px;'
    if (this.dropdownVisible) this.filter()
  }

  protected filter(): void {
    const val = this.filterInput.value.toLowerCase()
    const optionNodes = this.optionsElem.children
    let matches = false
    for (let i = 0; i < this.options.length && i < optionNodes.length; i++) {
      const match = this.options[i].name.toLowerCase().indexOf(val) > -1
      ;(optionNodes[i] as HTMLElement).style.display = match ? 'block' : 'none'
      if (match) matches = true
    }
    this.filterInput.style.display = 'block'
    this.noResultsElem.style.display = matches ? 'none' : 'block'
  }
}

export interface BranchDropdownCallbacks {
  onChange: (filter: BranchFilter, label: string) => void
}

export class BranchDropdown {
  private doc: Document
  private win: Window
  private elem: HTMLElement
  private currentValueElem: HTMLDivElement
  private menuElem: HTMLDivElement
  private filterInput: HTMLInputElement
  private optionsElem: HTMLDivElement
  private noResultsElem: HTMLDivElement
  private globInput: HTMLInputElement
  private branches: BranchInfo[] = []
  private filter: BranchFilter = { mode: 'all', patterns: [], selected: [] }
  private showRemote = true
  private dropdownVisible = false
  private callbacks: BranchDropdownCallbacks

  constructor(doc: Document, win: Window, id: string, callbacks: BranchDropdownCallbacks) {
    this.doc = doc
    this.win = win
    this.callbacks = callbacks
    const elem = doc.getElementById(id)
    if (!elem) throw new Error('Branch dropdown #' + id + ' was not found')
    this.elem = elem
    this.elem.classList.add('dropdown', 'branchDropdown')

    const filter = doc.createElement('div')
    filter.className = 'dropdownFilter'
    this.filterInput = doc.createElement('input')
    this.filterInput.className = 'dropdownFilterInput branchFilterInput'
    this.filterInput.placeholder = 'Filter branches...'
    filter.appendChild(this.filterInput)

    this.menuElem = doc.createElement('div')
    this.menuElem.className = 'dropdownMenu branchMenu'
    this.menuElem.appendChild(filter)

    const showAll = doc.createElement('div')
    showAll.className = 'dropdownOption branchShowAll'
    showAll.dataset.branchAction = 'all'
    showAll.textContent = 'Show All'
    this.menuElem.appendChild(showAll)

    const globRow = doc.createElement('div')
    globRow.className = 'branchGlobRow'
    this.globInput = doc.createElement('input')
    this.globInput.className = 'branchGlobInput'
    this.globInput.type = 'text'
    this.globInput.placeholder = 'Custom glob, e.g. feature/*'
    this.globInput.setAttribute('aria-label', 'Custom branch glob')
    const applyBtn = doc.createElement('button')
    applyBtn.type = 'button'
    applyBtn.className = 'roundedBtn branchGlobApply'
    applyBtn.textContent = 'Apply'
    globRow.appendChild(this.globInput)
    globRow.appendChild(applyBtn)
    this.menuElem.appendChild(globRow)

    this.optionsElem = doc.createElement('div')
    this.optionsElem.className = 'dropdownOptions branchOptions'
    this.menuElem.appendChild(this.optionsElem)

    this.noResultsElem = doc.createElement('div')
    this.noResultsElem.className = 'dropdownNoResults'
    this.noResultsElem.textContent = 'No results found.'
    this.menuElem.appendChild(this.noResultsElem)

    this.currentValueElem = doc.createElement('div')
    this.currentValueElem.className = 'dropdownCurrentValue'
    this.elem.appendChild(this.currentValueElem)
    this.elem.appendChild(this.menuElem)

    applyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      const patterns = this.globInput.value
        .split(/[\s,]+/)
        .map((p) => p.trim())
        .filter(Boolean)
      this.commitFilter({ mode: patterns.length ? 'glob' : 'all', patterns, selected: [] })
    })
    this.globInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        applyBtn.click()
      }
    })

    doc.addEventListener(
      'click',
      (event) => {
        const target = event.target as HTMLElement | null
        if (!target) return
        if (target === this.currentValueElem) {
          this.toggle()
          return
        }
        if (this.contains(target)) {
          const action = target.closest('[data-branch-action]') as HTMLElement | null
          if (action) {
            const kind = action.dataset.branchAction
            if (kind === 'all') this.commitFilter({ mode: 'all', patterns: [], selected: [] })
            else if (kind === 'branch') this.toggleBranch(action.dataset.branchName || '')
            event.stopPropagation()
            return
          }
          const option = target.closest('.branchOption') as HTMLElement | null
          if (option) {
            this.toggleBranch(option.dataset.branchName || '')
            event.stopPropagation()
          }
          return
        }
        if (target.closest && target.closest('.dropdown') !== this.elem) this.close()
      },
      true
    )
    doc.addEventListener(
      'contextmenu',
      () => {
        this.close()
      },
      true
    )
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') this.close()
      },
      true
    )
    this.filterInput.addEventListener('input', () => this.applyTextFilter())
  }

  public setBranches(branches: BranchInfo[], filter: BranchFilter, showRemote: boolean): void {
    this.branches = branches || []
    this.filter = filter || { mode: 'all', patterns: [], selected: [] }
    this.showRemote = showRemote
    this.elem.classList.add('loaded')
    this.globInput.value = (this.filter.patterns || []).join(', ')
    this.render()
  }

  public setFilter(filter: BranchFilter, showRemote = this.showRemote): void {
    this.filter = filter
    this.showRemote = showRemote
    this.globInput.value = (this.filter.patterns || []).join(', ')
    this.render()
  }

  public setShowRemote(showRemote: boolean): void {
    this.showRemote = showRemote
    this.render()
  }

  public refresh(): void {
    this.render()
  }

  public close(): void {
    this.elem.classList.remove('dropdownOpen')
    this.dropdownVisible = false
  }

  public open(): void {
    this.dropdownVisible = true
    this.elem.classList.add('dropdownOpen')
    this.filterInput.value = ''
    this.applyTextFilter()
    this.filterInput.focus()
  }

  public toggle(): void {
    if (this.dropdownVisible) this.close()
    else this.open()
  }

  public isOpen(): boolean {
    return this.dropdownVisible
  }

  public getElement(): HTMLElement {
    return this.elem
  }

  private contains(target: Node): boolean {
    return this.elem.contains(target)
  }

  private toggleBranch(name: string): void {
    if (!name) return
    const selection = new Set(this.filter.mode === 'selected' ? this.filter.selected : [])
    if (this.filter.mode === 'selected' && selection.has(name)) selection.delete(name)
    else selection.add(name)
    const selected = Array.from(selection)
    this.commitFilter({
      mode: selected.length ? 'selected' : 'all',
      patterns: this.filter.patterns || [],
      selected
    })
  }

  private commitFilter(next: BranchFilter): void {
    this.filter = next
    this.globInput.value = (this.filter.patterns || []).join(', ')
    this.callbacks.onChange(next, this.label())
    this.render()
  }

  public label(): string {
    if (this.filter.mode === 'glob') {
      return 'Custom: ' + ((this.filter.patterns || []).join(', ') || '*')
    }
    if (this.filter.mode === 'selected') {
      const names = this.filter.selected || []
      if (names.length === 1) return names[0]
      return 'Selected Branches (' + names.length + ')'
    }
    return 'Show All'
  }

  private render(): void {
    this.currentValueElem.textContent = this.label()
    const candidates = this.branches.filter(
      (branch) => branch.type !== 'tag' && (branch.type !== 'remote' || this.showRemote)
    )
    let html = ''
    for (const branch of candidates) {
      const selected = this.filter.mode === 'selected' && (this.filter.selected || []).indexOf(branch.name) !== -1
      const kind = branch.type === 'remote' ? 'remote' : branch.current ? 'current' : 'local'
      html +=
        '<div class="dropdownOption branchOption' +
        (selected ? ' selected' : '') +
        '" data-branch-action="branch" data-branch-name="' +
        escapeHtml(branch.name) +
        '" data-branch-type="' +
        escapeHtml(branch.type) +
        '">' +
        '<span class="branchOptionCheck">' +
        (selected ? '✓' : '') +
        '</span><span class="branchOptionName">' +
        escapeHtml(branch.name) +
        '</span><span class="branchOptionKind">' +
        kind +
        '</span></div>'
    }
    this.optionsElem.innerHTML = html
    const showAll = this.menuElem.querySelector('.branchShowAll') as HTMLElement | null
    if (showAll) showAll.classList.toggle('selected', this.filter.mode === 'all')
    this.noResultsElem.style.display = candidates.length ? 'none' : 'block'
    this.applyTextFilter()
  }

  private applyTextFilter(): void {
    const query = this.filterInput.value.trim().toLowerCase()
    const nodes = this.optionsElem.querySelectorAll('.branchOption')
    let matches = false
    nodes.forEach((node) => {
      const el = node as HTMLElement
      const label = ((el.dataset.branchName || '') + ' ' + (el.dataset.branchType || '')).toLowerCase()
      const visible = !query || label.indexOf(query) !== -1
      el.style.display = visible ? 'block' : 'none'
      if (visible) matches = true
    })
    this.noResultsElem.style.display = matches ? 'none' : 'block'
    if (this.dropdownVisible) {
      this.filterInput.style.display = 'block'
    }
  }
}
