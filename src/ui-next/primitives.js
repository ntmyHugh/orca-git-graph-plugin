/*---------------------------------------------------------------------------------------------
 *  VSCode UI primitives — standalone DOM/JS port for P1.
 *
 *  Behaviors and DOM class structures follow Microsoft VSCode 1.151.1 (MIT), commit
 *  5333c1dd678257d8b3d71cbd683e0923ad2d3d0d:
 *    base/browser/ui/{button,actionbar,toolbar,progressbar,menu,contextview,iconLabel,
 *      inputbox,findinput,toggle,list,tree}
 *  RangeMap is a direct port of src/vs/base/browser/ui/list/rangeMap.ts.
 *  See references/vscode-ui/SOURCE.md and THIRD_PARTY_NOTICES.md.
 *--------------------------------------------------------------------------------------------*/
(function (root) {
  'use strict'

  const UI = (root.UINext = root.UINext || {})
  const icons = UI.icons || {
    stripIcons: (x) => String(x == null ? '' : x),
    setIconLabel: (el, text) => {
      el.textContent = text
      return el
    }
  }

  // ---------------------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------------------
  function docOf(node) {
    return (node && node.ownerDocument) || root.document
  }

  function create(doc, tag, className, attrs) {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue
        if (key === 'text') node.textContent = value
        else if (key === 'html') node.innerHTML = value
        else if (key === 'tabIndex') node.tabIndex = value
        else if (value === true) node.setAttribute(key, '')
        else node.setAttribute(key, String(value))
      }
    }
    return node
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild)
  }

  function stop(e) {
    if (!e) return
    if (e.preventDefault) e.preventDefault()
    if (e.stopPropagation) e.stopPropagation()
  }

  function focusSafely(node) {
    if (!node || typeof node.focus !== 'function') return
    try {
      node.focus({ preventScroll: true })
    } catch (_) {
      try {
        node.focus()
      } catch (_) {
        /* jsdom / detached nodes */
      }
    }
  }

  function normalizeIconName(name) {
    return String(name == null ? '' : name).replace(/^codicon-/, '')
  }

  // Accepts `sync`, `sync~spin`, `codicon-sync` -> ['codicon', 'codicon-sync', 'codicon-modifier-spin']
  function iconClassList(iconSpec) {
    const raw = normalizeIconName(iconSpec)
    if (!raw) return []
    const parts = raw.split('~')
    const classes = ['codicon', 'codicon-' + parts[0]]
    if (parts[1]) classes.push('codicon-modifier-' + parts[1])
    return classes
  }

  // ---------------------------------------------------------------------------
  // Action model + menu grouping/sorting
  // ---------------------------------------------------------------------------
  const SEPARATOR_ID = 'separator'

  function separator(label, options) {
    const item = Object.assign({ id: SEPARATOR_ID, type: 'separator', label: label || '' }, options || {})
    return item
  }

  function isSeparator(action) {
    return !!action && (action.type === 'separator' || action.id === SEPARATOR_ID)
  }

  function parseGroup(group) {
    const raw = String(group || '')
    const at = raw.lastIndexOf('@')
    if (at >= 0) {
      const order = Number(raw.slice(at + 1))
      return { key: raw.slice(0, at), order: Number.isFinite(order) ? order : 0 }
    }
    return { key: raw, order: 0 }
  }

  function groupOf(item, options) {
    const parsed = parseGroup(item.group)
    let order = parsed.order
    if (typeof item.order === 'number') order = item.order
    else if (options && options.defaultOrder != null && !item.group) order = options.defaultOrder
    return { key: parsed.key, order }
  }

  // Sorts actions by group then order, stable. Mirrors VSCode menu item sorting.
  function sortMenuItems(items, options) {
    const list = []
    ;(items || []).forEach((item, index) => {
      if (!item || item.visible === false) return
      list.push({ item, index, group: groupOf(item, options) })
    })
    list.sort((a, b) => {
      if (a.item && a.group.key !== b.group.key) return a.group.key < b.group.key ? -1 : 1
      if (a.group.order !== b.group.order) return a.group.order - b.group.order
      return a.index - b.index
    })
    return list.map((entry) => entry.item)
  }

  function getGroupTitle(item, options) {
    if (!options) return undefined
    if (typeof options.getGroupTitle === 'function') {
      const title = options.getGroupTitle(item)
      if (title) return title
    }
    const key = groupOf(item, options).key
    if (options.groupTitles && Object.prototype.hasOwnProperty.call(options.groupTitles, key)) {
      return options.groupTitles[key]
    }
    return item.groupTitle
  }

  // Removes leading/trailing/consecutive separators and introduces each group with a
  // separator labeled with its title (cleanMenuActions in menu.ts).
  function cleanMenuActions(actions, options) {
    const result = []
    let pending = undefined
    for (const action of actions) {
      if (isSeparator(action)) {
        if (!pending || pending.label || action.label) pending = action
      } else {
        const isGroupStart = !!pending || result.length === 0
        const title = (pending && pending.label) || (isGroupStart ? getGroupTitle(action, options) : undefined)
        if (title) {
          result.push(pending && pending.label ? pending : separator(title))
        } else if (pending && result.length > 0) {
          result.push(pending)
        }
        pending = undefined
        result.push(action)
      }
    }
    // Drop a trailing separator (it never introduces anything).
    while (result.length && isSeparator(result[result.length - 1]) && !result[result.length - 1].label) {
      result.pop()
    }
    return result
  }

  // VSCode's menu service inserts a Separator between menu groups before cleanup.
  function insertGroupSeparators(actions, options) {
    const result = []
    let lastKey
    let hasAction = false
    for (const action of actions) {
      if (isSeparator(action)) {
        result.push(action)
        continue
      }
      const key = groupOf(action, options).key
      if (hasAction && key !== lastKey) result.push(separator())
      result.push(action)
      lastKey = key
      hasAction = true
    }
    return result
  }

  function buildMenuItems(items, options) {
    const opts = options || {}
    return cleanMenuActions(insertGroupSeparators(sortMenuItems(items || [], opts), opts), opts)
  }

  // ---------------------------------------------------------------------------
  // ActionBar + Toolbar
  // ---------------------------------------------------------------------------
  function actionLooksIconOnly(action) {
    if (action.icon && !action.label) return true
    if (!action.label && action.class && /\bcodicon-/.test(action.class)) return true
    return false
  }

  function extractIconFromClass(className) {
    const match = /\bcodicon-([a-z0-9-]+)/.exec(className || '')
    return match ? match[1] : null
  }

  class ActionBar {
    constructor(container, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.context = this.options.context
      this.orientation = this.options.orientation === 'vertical' ? 'vertical' : 'horizontal'
      this.domNode = create(this.doc, 'div', 'monaco-action-bar' + (this.orientation === 'vertical' ? ' vertical' : ''))
      this.actionsList = create(this.doc, 'ul', 'actions-container')
      this.actionsList.setAttribute('role', this.options.ariaRole || 'toolbar')
      if (this.options.ariaLabel) this.actionsList.setAttribute('aria-label', this.options.ariaLabel)
      this.actionsList.style.height = '100%'
      this.domNode.appendChild(this.actionsList)
      container.appendChild(this.domNode)
      this.entries = []
      this._openMenu = null
      this._onKeyDown = (e) => this._handleKeyDown(e)
      this.domNode.addEventListener('keydown', this._onKeyDown)
      if (this.options.actions) this.setActions(this.options.actions)
    }

    setContext(context) {
      this.context = context
    }

    setActions(actions) {
      this.clear()
      for (const action of actions || []) this.push(action)
      return this
    }

    push(action) {
      if (!action) return this
      const li = create(this.doc, 'li', 'action-item')
      li.setAttribute('role', 'presentation')
      if (action.statusBarAction) li.classList.add('scm-status-bar-action')
      const disabled = action.enabled === false

      if (isSeparator(action)) {
        const sep = create(this.doc, 'a', 'action-label separator')
        sep.setAttribute('role', 'presentation')
        li.appendChild(sep)
        this.actionsList.appendChild(li)
        this.entries.push({ action, li, label: sep, separator: true })
        return this
      }

      const hasSubmenu = Array.isArray(action.actions) && action.actions.length > 0 && this.orientation !== 'vertical'
      let label
      if (hasSubmenu) {
        li.classList.add('menu-entry', 'action-dropdown-item')
        const wrapper = create(this.doc, 'div', 'monaco-dropdown-with-default')
        const actionContainer = create(this.doc, 'div', 'action-container menu-entry')
        label = this._createLabel(action)
        label.setAttribute('role', 'button')
        label.tabIndex = disabled ? -1 : 0
        label.addEventListener('click', (e) => {
          stop(e)
          this._run(action, e)
        })
        label.addEventListener('keydown', (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            stop(e)
            this._run(action, e)
          }
        })
        actionContainer.appendChild(label)
        wrapper.appendChild(actionContainer)

        const dropdownContainer = create(this.doc, 'div', 'dropdown-action-container')
        const dropdown = create(this.doc, 'div', 'monaco-dropdown')
        const dropdownLabel = create(this.doc, 'div', 'dropdown-label')
        const chevron = create(this.doc, 'a', 'action-label codicon codicon-drop-down-button')
        chevron.setAttribute('role', 'button')
        chevron.setAttribute('aria-haspopup', 'true')
        chevron.setAttribute('aria-expanded', 'false')
        const dropdownTitle = action.dropdownTitle || 'More Actions...'
        chevron.setAttribute('aria-label', dropdownTitle)
        chevron.title = dropdownTitle
        if (disabled) {
          chevron.classList.add('disabled')
          chevron.setAttribute('aria-disabled', 'true')
          chevron.tabIndex = -1
        } else {
          chevron.tabIndex = 0
        }
        chevron.addEventListener('click', (e) => {
          stop(e)
          if (!disabled) this._toggleDropdown(chevron, action)
        })
        chevron.addEventListener('keydown', (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            stop(e)
            this._toggleDropdown(chevron, action)
          }
        })
        dropdownLabel.appendChild(chevron)
        dropdown.appendChild(dropdownLabel)
        dropdownContainer.appendChild(dropdown)
        wrapper.appendChild(dropdownContainer)
        li.appendChild(wrapper)
        if (disabled) {
          li.classList.add('disabled')
          label.classList.add('disabled')
          label.setAttribute('aria-disabled', 'true')
          actionContainer.classList.add('disabled')
          dropdownContainer.classList.add('disabled')
        }
        chevron.classList.toggle('disabled', disabled)
      } else {
        label = this._createLabel(action)
        label.setAttribute('role', 'button')
        label.tabIndex = disabled ? -1 : 0
        if (action.keybinding) {
          label.title = (label.title || '') + ' (' + action.keybinding + ')'
        }
        if (action.checked !== undefined) {
          label.classList.toggle('checked', !!action.checked)
          label.setAttribute('aria-pressed', String(!!action.checked))
        }
        label.addEventListener('click', (e) => {
          stop(e)
          this._run(action, e)
        })
        label.addEventListener('keydown', (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            stop(e)
            this._run(action, e)
          }
        })
        li.appendChild(label)
        if (disabled) {
          li.classList.add('disabled')
          label.classList.add('disabled')
          label.setAttribute('aria-disabled', 'true')
        }
      }
      this.actionsList.appendChild(li)
      this.entries.push({ action, li, label, chevron: hasSubmenu ? li.querySelector('.codicon-drop-down-button') : null })
      return this
    }

    _createLabel(action) {
      const label = create(this.doc, 'a', 'action-label')
      const iconOnly = actionLooksIconOnly(action)
      const iconName = action.icon ? iconClassList(action.icon) : extractIconFromClass(action.class)
      if (action.class) {
        const parts = String(action.class).split(/\s+/).filter(Boolean)
        for (const part of parts) label.classList.add(part)
        if (parts.some((part) => /^codicon-/.test(part))) label.classList.add('codicon')
      }
      if (iconOnly && iconName) {
        if (Array.isArray(iconName)) label.classList.add(...iconName)
        else label.classList.add('codicon', 'codicon-' + iconName)
        label.classList.add('icon')
      } else {
        icons.setIconLabel(label, action.label || '')
      }
      if (action.menu) {
        label.setAttribute('aria-haspopup', 'true')
        label.setAttribute('aria-expanded', 'false')
      }
      const title = action.tooltip || icons.stripIcons(action.label || '') || ''
      if (title) {
        label.title = title
        label.setAttribute('aria-label', title)
      }
      return label
    }

    _run(action, event) {
      if (!action || action.enabled === false || isSeparator(action)) return
      if (action.menu) {
        const anchor = (event && event.currentTarget) || this.actionsList
        if (this._openMenu) {
          const existing = this._openMenu
          this._openMenu = null
          existing.close()
          if (existing._anchor === anchor) return
        }
        const items = typeof action.menu === 'function' ? action.menu(action, this.context) : action.menu
        let controller
        controller = showContextMenu({
          anchor,
          items,
          context: this.context,
          container: this.options.menuContainer || this.doc.body,
          ariaLabel: action.tooltip || action.label || 'Menu',
          groupTitles: action.groupTitles || this.options.groupTitles,
          getGroupTitle: this.options.getGroupTitle,
          onAction: (item, ev) => {
            if (typeof action.onMenuAction === 'function') action.onMenuAction(item, ev)
            else if (typeof this.options.onAction === 'function') this.options.onAction(item, this.context, ev)
            else if (typeof item.run === 'function') item.run(item, this.context, ev)
          },
          onHide: () => {
            if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'false')
            if (this._openMenu === controller) this._openMenu = null
          }
        })
        controller._anchor = anchor
        this._openMenu = controller
        if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'true')
        return
      }
      const runner = this.options.actionRunner || this.options.onAction
      if (typeof runner === 'function') runner.call(this, action, this.context, event)
      else if (typeof action.run === 'function') action.run(action, this.context, event)
    }

    _toggleDropdown(chevron, action) {
      if (this._openMenu) {
        const existing = this._openMenu
        this._openMenu = null
        existing.close()
        if (existing._anchor === chevron) return
      }
      const items = Array.isArray(action.dropdownItems) ? action.dropdownItems : action.actions || []
      const controller = showContextMenu({
        anchor: chevron,
        items,
        context: this.context,
        container: this.options.menuContainer || this.doc.body,
        ariaLabel: action.dropdownTitle || action.tooltip || action.label,
        groupTitles: action.groupTitles,
        getGroupTitle: this.options.getGroupTitle,
        onAction: (item, ev) => {
          if (typeof action.onDropdownAction === 'function') action.onDropdownAction(item, ev)
          else if (typeof this.options.onAction === 'function') this.options.onAction(item, this.context, ev)
          else if (typeof item.run === 'function') item.run(item, this.context, ev)
        },
        onHide: () => {
          chevron.setAttribute('aria-expanded', 'false')
          if (this._openMenu === controller) this._openMenu = null
        }
      })
      controller._anchor = chevron
      chevron.setAttribute('aria-expanded', 'true')
      this._openMenu = controller
    }

    _handleKeyDown(e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Home' && e.key !== 'End') {
        return
      }
      const focusables = Array.from(
        this.actionsList.querySelectorAll(
          '.action-item:not(.disabled) > .action-label:not(.separator), .action-item:not(.disabled) .dropdown-label > .action-label'
        )
      )
      if (!focusables.length) return
      const current = focusables.indexOf(this.doc.activeElement)
      let next = current
      const forwardKey = this.orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight'
      const backwardKey = this.orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft'
      if (e.key === forwardKey) next = (current + 1) % focusables.length
      else if (e.key === backwardKey) next = (current - 1 + focusables.length) % focusables.length
      else if (e.key === 'Home') next = 0
      else if (e.key === 'End') next = focusables.length - 1
      else return
      stop(e)
      focusSafely(focusables[next])
    }

    clear() {
      if (this._openMenu) {
        const menu = this._openMenu
        this._openMenu = null
        menu.close()
      }
      clearNode(this.actionsList)
      this.entries = []
    }

    dispose() {
      this.clear()
      this.domNode.removeEventListener('keydown', this._onKeyDown)
      this.domNode.remove()
    }
  }

  class Toolbar {
    constructor(container, options) {
      this.doc = docOf(container)
      this.domNode = create(this.doc, 'div', 'monaco-toolbar')
      container.appendChild(this.domNode)
      this.actionBar = new ActionBar(this.domNode, options)
    }

    setActions(actions) {
      this.actionBar.setActions(actions)
      return this
    }

    dispose() {
      this.actionBar.dispose()
      this.domNode.remove()
    }
  }

  // ---------------------------------------------------------------------------
  // Button + ButtonWithDropdown
  // ---------------------------------------------------------------------------
  class Button {
    constructor(container, options) {
      this.options = Object.assign({ supportIcons: true }, options || {})
      this.doc = docOf(container)
      this._label = ''
      this._onClick = this.options.onClick || null
      this._busy = false
      const el = create(this.doc, 'a', 'monaco-button default-colors')
      el.setAttribute('role', 'button')
      el.tabIndex = 0
      if (this.options.secondary) el.classList.add('secondary')
      if (this.options.small) el.classList.add('small')
      if (this.options.supportShortLabel) {
        el.classList.add('monaco-text-button-with-short-label')
        this._labelShortElement = create(this.doc, 'div', 'monaco-button-label-short')
        this._labelElement = create(this.doc, 'div', 'monaco-button-label')
        el.appendChild(this._labelShortElement)
        el.appendChild(this._labelElement)
      }
      if (typeof this.options.title === 'string') {
        el.title = this.options.title
        el.setAttribute('aria-label', this.options.ariaLabel || this.options.title)
      }
      if (typeof this.options.ariaLabel === 'string') el.setAttribute('aria-label', this.options.ariaLabel)
      container.appendChild(el)
      this.element = el
      this.enabled = !this.options.disabled
      el.addEventListener('click', (e) => {
        if (!this.enabled) {
          stop(e)
          return
        }
        this._fireClick(e)
      })
      el.addEventListener('keydown', (e) => {
        if (this.enabled && (e.key === 'Enter' || e.key === ' ')) {
          stop(e)
          this._fireClick(e)
        } else if (e.key === 'Escape') {
          stop(e)
          el.blur()
        }
      })
      if (this.options.label !== undefined) this.label = this.options.label
      if (this.options.shortLabel !== undefined) this.labelShort = this.options.shortLabel
    }

    _fireClick(event) {
      if (typeof this._onClick === 'function') this._onClick(event)
    }

    _setContent(element, value) {
      if (this.options.supportIcons) icons.setIconLabel(element, value == null ? '' : String(value))
      else element.textContent = value == null ? '' : String(value)
    }

    get label() {
      return this._label
    }

    set label(value) {
      this._label = value
      this.element.classList.add('monaco-text-button')
      const target = this.options.supportShortLabel ? this._labelElement : this.element
      this._setContent(target, value)
      if (!this.options.title || this.options.title === true) {
        const plain = icons.stripIcons(value)
        this.element.title = plain
        if (!this.options.ariaLabel) this.element.setAttribute('aria-label', plain)
      }
    }

    set labelShort(value) {
      if (!this.options.supportShortLabel || !this._labelShortElement) return
      this._setContent(this._labelShortElement, value)
    }

    set icon(name) {
      const old = Array.from(this.element.classList).filter((cls) => cls.startsWith('codicon-') || cls === 'codicon')
      this.element.classList.remove(...old)
      this.element.classList.add(...icons.classNameArray(name))
    }

    get enabled() {
      return !this.element.classList.contains('disabled')
    }

    set enabled(value) {
      if (value) {
        this.element.classList.remove('disabled')
        this.element.setAttribute('aria-disabled', 'false')
        this.element.tabIndex = 0
      } else {
        this.element.classList.add('disabled')
        this.element.setAttribute('aria-disabled', 'true')
      }
    }

    get checked() {
      return this.element.classList.contains('checked')
    }

    set checked(value) {
      this.element.classList.toggle('checked', !!value)
      this.element.setAttribute('aria-pressed', String(!!value))
    }

    set secondary(value) {
      this.element.classList.toggle('secondary', !!value)
      this.options.secondary = !!value
    }

    setTitle(title) {
      this.element.title = title
      if (!this.options.ariaLabel) this.element.setAttribute('aria-label', title)
    }

    setAriaLabel(ariaLabel) {
      this.element.setAttribute('aria-label', ariaLabel)
    }

    focus() {
      focusSafely(this.element)
    }

    hasFocus() {
      return this.doc.activeElement === this.element
    }

    dispose() {
      this.element.remove()
    }
  }

  class ButtonWithDropdown {
    constructor(container, options) {
      this.options = Object.assign({ addPrimaryActionToDropdown: true, supportIcons: true }, options || {})
      this.doc = docOf(container)
      this.element = create(this.doc, 'div', 'monaco-button-dropdown default-colors')
      container.appendChild(this.element)

      this._onDidClick = this.options.onClick || (() => {})
      this.primaryButton = new Button(this.element, {
        label: this.options.label || '',
        title: this.options.title,
        ariaLabel: this.options.ariaLabel,
        secondary: this.options.secondary,
        small: this.options.small,
        disabled: this.options.disabled,
        supportIcons: this.options.supportIcons,
        supportShortLabel: this.options.supportShortLabel,
        shortLabel: this.options.shortLabel,
        onClick: (event) => this._onDidClick(event)
      })
      if (this.options.shortLabel !== undefined) this.primaryButton.labelShort = this.options.shortLabel

      this.separatorContainer = create(this.doc, 'div', 'monaco-button-dropdown-separator')
      this.separator = create(this.doc, 'div')
      this.separatorContainer.appendChild(this.separator)
      this.element.appendChild(this.separatorContainer)

      this.dropdownButton = new Button(this.element, {
        secondary: this.options.secondary,
        small: this.options.small,
        disabled: this.options.disabled,
        supportIcons: true,
        title: this.options.dropdownTitle || 'More Actions...',
        ariaLabel: this.options.dropdownTitle || 'More Actions...',
        onClick: (event) => this._openDropdown(event)
      })
      this.dropdownButton.element.setAttribute('aria-haspopup', 'true')
      this.dropdownButton.element.setAttribute('aria-expanded', 'false')
      this.dropdownButton.element.classList.add('monaco-dropdown-button')
      this.dropdownButton.icon = 'drop-down-button'
      this._menu = null
      this.enabled = !this.options.disabled
    }

    _openDropdown(event) {
      if (this._menu) {
        const menu = this._menu
        this._menu = null
        menu.close()
        return
      }
      const actions = Array.isArray(this.options.actions) ? this.options.actions.slice() : []
      const primaryAction = {
        id: this.options.primaryActionId || 'primaryAction',
        label: icons.stripIcons(this.options.label || ''),
        run: () => this._onDidClick(event)
      }
      const items = this.options.addPrimaryActionToDropdown ? [primaryAction, separator(), ...actions] : actions
      const controller = showContextMenu({
        anchor: this.dropdownButton.element,
        items,
        context: this.options.context,
        container: this.options.menuContainer || this.doc.body,
        ariaLabel: this.options.dropdownTitle || 'More Actions...',
        groupTitles: this.options.groupTitles,
        onAction: (item, ev) => {
          if (typeof item.run === 'function') item.run(item, ev)
        },
        onHide: () => {
          this.dropdownButton.element.setAttribute('aria-expanded', 'false')
          if (this._menu === controller) this._menu = null
        }
      })
      this._menu = controller
      this.dropdownButton.element.setAttribute('aria-expanded', 'true')
    }

    get label() {
      return this.primaryButton.label
    }

    set label(value) {
      this.primaryButton.label = value
    }

    get enabled() {
      return this.primaryButton.enabled
    }

    set enabled(enabled) {
      this.primaryButton.enabled = enabled
      this.dropdownButton.enabled = enabled
      this.element.classList.toggle('disabled', !enabled)
    }

    set checked(value) {
      this.primaryButton.checked = value
    }

    get checked() {
      return this.primaryButton.checked
    }

    setTitle(title) {
      this.primaryButton.setTitle(title)
    }

    setAriaLabel(ariaLabel) {
      this.primaryButton.setAriaLabel(ariaLabel)
    }

    focus() {
      this.primaryButton.focus()
    }

    dispose() {
      if (this._menu) {
        const menu = this._menu
        this._menu = null
        menu.close()
      }
      this.primaryButton.dispose()
      this.dropdownButton.dispose()
      this.element.remove()
    }
  }

  // ---------------------------------------------------------------------------
  // ProgressBar (progressbar.ts + progressbar.css)
  // ---------------------------------------------------------------------------
  class ProgressBar {
    constructor(container, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.workedVal = 0
      this.totalWork = undefined
      this.element = create(this.doc, 'div', 'monaco-progress-container')
      this.element.setAttribute('role', 'progressbar')
      this.element.setAttribute('aria-valuemin', '0')
      this.element.setAttribute('aria-label', this.options.ariaLabel || 'Progress')
      container.appendChild(this.element)
      this.bit = create(this.doc, 'div', 'progress-bit')
      if (this.options.progressBarBackground) this.bit.style.backgroundColor = this.options.progressBarBackground
      this.element.appendChild(this.bit)
      this._longRunningTimer = null
      this._doneTimer = null
    }

    _off() {
      this.bit.style.width = 'inherit'
      this.bit.style.opacity = '1'
      this.element.classList.remove('active', 'infinite', 'infinite-long-running', 'discrete', 'done')
      this.workedVal = 0
      this.totalWork = undefined
      if (this._longRunningTimer) {
        clearTimeout(this._longRunningTimer)
        this._longRunningTimer = null
      }
      if (this._doneTimer) {
        clearTimeout(this._doneTimer)
        this._doneTimer = null
      }
    }

    done() {
      return this._doDone(true)
    }

    stop() {
      return this._doDone(false)
    }

    _doDone(delayed) {
      this.element.classList.add('done')
      if (!this.element.classList.contains('infinite')) {
        this.bit.style.width = 'inherit'
      } else {
        this.bit.style.opacity = '0'
      }
      if (delayed) {
        this._doneTimer = setTimeout(() => {
          this._doneTimer = null
          this._off()
        }, 200)
      } else {
        this._off()
      }
      return this
    }

    infinite() {
      this.bit.style.width = '2%'
      this.bit.style.opacity = '1'
      this.element.classList.remove('discrete', 'done', 'infinite-long-running')
      this.element.classList.add('active', 'infinite')
      if (this._longRunningTimer) clearTimeout(this._longRunningTimer)
      this._longRunningTimer = setTimeout(() => {
        this._longRunningTimer = null
        this.element.classList.add('infinite-long-running')
      }, ProgressBar.LONG_RUNNING_INFINITE_THRESHOLD)
      return this
    }

    total(value) {
      this.workedVal = 0
      this.totalWork = value
      this.element.setAttribute('aria-valuemax', String(value))
      return this
    }

    hasTotal() {
      return typeof this.totalWork === 'number'
    }

    worked(value) {
      value = Math.max(1, Number(value))
      return this._setWorked(this.workedVal + value)
    }

    setWorked(value) {
      value = Math.max(1, Number(value))
      return this._setWorked(value)
    }

    _setWorked(value) {
      const totalWork = this.totalWork || 100
      this.workedVal = Math.min(totalWork, value)
      this.element.classList.remove('infinite', 'infinite-long-running', 'done')
      this.element.classList.add('active', 'discrete')
      this.element.setAttribute('aria-valuenow', String(value))
      this.bit.style.width = 100 * (this.workedVal / totalWork) + '%'
      return this
    }

    getContainer() {
      return this.element
    }

    show(delay) {
      if (typeof delay === 'number') {
        this._showTimer = setTimeout(() => {
          this._showTimer = null
          this.element.style.display = ''
        }, delay)
      } else {
        this.element.style.display = ''
      }
    }

    hide() {
      if (this._showTimer) {
        clearTimeout(this._showTimer)
        this._showTimer = null
      }
      this.element.style.display = 'none'
    }

    isActive() {
      return this.element.classList.contains('active')
    }

    dispose() {
      this._off()
      this.element.remove()
    }
  }
  ProgressBar.LONG_RUNNING_INFINITE_THRESHOLD = 10000

  // ---------------------------------------------------------------------------
  // Toggle + Checkbox (toggle.ts + toggle.css)
  // ---------------------------------------------------------------------------
  class Toggle {
    constructor(options) {
      this.options = options || {}
      this.doc = this.options.doc || docOf(this.options.container)
      this._checked = !!this.options.isChecked
      this._icon = this.options.icon || null
      this._title = this.options.title || ''
      this._onChange = typeof this.options.onChange === 'function' ? this.options.onChange : () => {}
      const classes = ['monaco-custom-toggle']
      if (this._icon) classes.push(...icons.classNameArray(this._icon))
      if (this.options.actionClassName) classes.push(...String(this.options.actionClassName).split(/\s+/).filter(Boolean))
      if (this._checked) classes.push('checked')
      this.domNode = create(this.doc, 'div', classes.join(' '))
      if (!this.options.notFocusable) this.domNode.tabIndex = 0
      this.domNode.setAttribute('role', 'checkbox')
      this.domNode.setAttribute('aria-checked', String(this._checked))
      this.setTitle(this._title)
      if (this.options.disabled) this.disable()
      this.domNode.addEventListener('click', (e) => {
        stop(e)
        if (!this.enabled) return
        this.checked = !this._checked
        this._onChange(false)
      })
      this.domNode.addEventListener('keydown', (e) => {
        if (!this.enabled) return
        if (e.key === ' ' || e.key === 'Enter') {
          stop(e)
          this.checked = !this._checked
          this._onChange(true)
        }
      })
    }

    get enabled() {
      return this.domNode.getAttribute('aria-disabled') !== 'true'
    }

    get checked() {
      return this._checked
    }

    set checked(value) {
      this._checked = !!value
      this.domNode.setAttribute('aria-checked', String(this._checked))
      this.domNode.classList.toggle('checked', this._checked)
      if (typeof this.options.onDidChange === 'function') this.options.onDidChange(this._checked)
    }

    setIcon(icon) {
      if (this._icon) this.domNode.classList.remove(...icons.classNameArray(this._icon))
      this._icon = icon || null
      if (this._icon) this.domNode.classList.add(...icons.classNameArray(this._icon))
    }

    setTitle(title) {
      this._title = title || ''
      const aria = icons.stripIcons(String(this._title))
      this.domNode.setAttribute('aria-label', aria)
      this.domNode.title = aria
    }

    enable() {
      this.domNode.setAttribute('aria-disabled', 'false')
      this.domNode.classList.remove('disabled')
      if (!this.options.notFocusable) this.domNode.tabIndex = 0
    }

    disable() {
      this.domNode.setAttribute('aria-disabled', 'true')
      this.domNode.classList.add('disabled')
      if (!this.options.notFocusable) this.domNode.tabIndex = -1
    }

    focus() {
      focusSafely(this.domNode)
    }

    dispose() {
      this.domNode.remove()
    }
  }

  // VSCode Checkbox = Toggle with actionClassName 'monaco-checkbox' and check icon when checked.
  class Checkbox {
    constructor(options) {
      this.options = options || {}
      this._onChange = typeof this.options.onChange === 'function' ? this.options.onChange : () => {}
      this.toggle = new Toggle({
        doc: this.options.doc,
        title: this.options.title || '',
        isChecked: !!this.options.isChecked,
        actionClassName: 'monaco-checkbox',
        icon: this.options.isChecked ? 'check' : null,
        disabled: this.options.disabled,
        onChange: (viaKeyboard) => {
          this.toggle.setIcon(this.toggle.checked ? 'check' : null)
          this._onChange(this.checked, viaKeyboard)
        }
      })
      this.domNode = this.toggle.domNode
    }

    get checked() {
      return this.toggle.checked
    }

    set checked(value) {
      this.toggle.checked = !!value
      this.toggle.setIcon(this.toggle.checked ? 'check' : null)
    }

    get enabled() {
      return this.toggle.enabled
    }

    // Used when the checkbox's external label is clicked (CheckboxActionViewItem behavior).
    toggleByLabel() {
      if (!this.toggle.enabled) return
      this.toggle.checked = !this.toggle.checked
      this.toggle.setIcon(this.toggle.checked ? 'check' : null)
      this._onChange(this.checked, false)
    }

    focus() {
      this.toggle.focus()
    }

    dispose() {
      this.toggle.dispose()
    }
  }

  // ---------------------------------------------------------------------------
  // InputBox (inputBox.ts + inputBox.css)
  // ---------------------------------------------------------------------------
  class InputBox {
    constructor(container, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.element = create(this.doc, 'div', 'monaco-inputbox idle')
      container.appendChild(this.element)
      this.wrapper = create(this.doc, 'div', 'ibwrapper')
      this.element.appendChild(this.wrapper)
      this.flexibleHeight = !!this.options.flexibleHeight
      this.input = create(this.doc, this.flexibleHeight ? 'textarea' : 'input', 'input empty')
      if (!this.flexibleHeight) this.input.setAttribute('type', 'text')
      this.input.setAttribute('autocorrect', 'off')
      this.input.setAttribute('autocapitalize', 'off')
      this.input.setAttribute('spellcheck', 'false')
      this.wrapper.appendChild(this.input)
      this.mirror = create(this.doc, 'div', 'mirror')
      this.wrapper.appendChild(this.mirror)
      this.messageContainer = create(this.doc, 'div', 'monaco-inputbox-container')
      this.messageContainer.style.display = 'none'
      this.messageElement = create(this.doc, 'span', 'monaco-inputbox-message')
      this.messageContainer.appendChild(this.messageElement)
      this.element.appendChild(this.messageContainer)

      if (this.options.placeholder) this.input.placeholder = this.options.placeholder
      if (this.options.ariaLabel) this.input.setAttribute('aria-label', this.options.ariaLabel)
      if (this.options.value !== undefined) this.input.value = this.options.value
      this._updateEmpty()
      this.input.addEventListener('focus', () => {
        this.element.classList.add('synthetic-focus')
        if (typeof this.options.onFocus === 'function') this.options.onFocus()
      })
      this.input.addEventListener('blur', () => {
        this.element.classList.remove('synthetic-focus')
        if (typeof this.options.onBlur === 'function') this.options.onBlur()
      })
      this.input.addEventListener('input', () => {
        this._updateEmpty()
        if (typeof this.options.onInput === 'function') this.options.onInput(this.input.value)
      })
      if (this.options.disabled) this.setEnabled(false)
      if (this.options.validationMessage) this.validate(this.options.validationMessage, this.options.validationType || 'error')
      this._syncTextareaHeight()
    }

    _updateEmpty() {
      const empty = !this.input.value
      this.input.classList.toggle('empty', empty)
      if (this.flexibleHeight) {
        this.mirror.textContent = this.input.value + (this.input.value.endsWith('\n') ? ' ' : '')
        this._syncTextareaHeight()
      }
    }

    _syncTextareaHeight() {
      if (!this.flexibleHeight) return
      const height = this.mirror && this.mirror.scrollHeight
      if (height) this.input.style.height = Math.max(24, height) + 'px'
    }

    get value() {
      return this.input.value
    }

    set value(value) {
      this.input.value = value == null ? '' : String(value)
      this._updateEmpty()
    }

    setPlaceholder(placeholder) {
      this.input.placeholder = placeholder || ''
    }

    setEnabled(enabled) {
      this.input.disabled = !enabled
      this.element.classList.toggle('disabled', !enabled)
    }

    validate(message, type) {
      const level = type || 'error'
      this.element.classList.remove('idle', 'info', 'warning', 'error')
      this.element.classList.add(level)
      this.messageContainer.style.display = ''
      this.messageElement.textContent = message || ''
      this.messageElement.className = 'monaco-inputbox-message ' + level
    }

    clearValidation() {
      this.element.classList.remove('info', 'warning', 'error')
      this.element.classList.add('idle')
      this.messageContainer.style.display = 'none'
      this.messageElement.textContent = ''
    }

    focus() {
      focusSafely(this.input)
      this.input.select && this.input.select()
    }

    dispose() {
      this.element.remove()
    }
  }

  // ---------------------------------------------------------------------------
  // FindInput (findInput.ts + findInput.css + findInputToggles.ts)
  // ---------------------------------------------------------------------------
  class FindInput {
    constructor(container, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.domNode = create(this.doc, 'div', 'monaco-findInput')
      container.appendChild(this.domNode)
      this.showCommonFindToggles = this.options.showCommonFindToggles !== false
      this.inputBox = new InputBox(this.domNode, {
        placeholder: this.options.placeholder || 'Find',
        ariaLabel: this.options.label || 'Find',
        value: this.options.value,
        onInput: (value) => {
          if (typeof this.options.onInput === 'function') this.options.onInput(value)
        }
      })
      this.controls = create(this.doc, 'div', 'controls')
      this.controls.style.display = this.showCommonFindToggles ? '' : 'none'
      if (this.showCommonFindToggles) {
        this.caseSensitive = new Toggle({
          doc: this.doc,
          icon: 'case-sensitive',
          title: 'Match Case',
          isChecked: !!this.options.caseSensitive,
          onChange: (viaKeyboard) => this._onToggleChange('caseSensitive', viaKeyboard)
        })
        this.wholeWord = new Toggle({
          doc: this.doc,
          icon: 'whole-word',
          title: 'Match Whole Word',
          isChecked: !!this.options.wholeWord,
          onChange: (viaKeyboard) => this._onToggleChange('wholeWord', viaKeyboard)
        })
        this.regex = new Toggle({
          doc: this.doc,
          icon: 'regex',
          title: 'Use Regular Expression',
          isChecked: !!this.options.regex,
          onChange: (viaKeyboard) => this._onToggleChange('regex', viaKeyboard)
        })
        this.controls.appendChild(this.caseSensitive.domNode)
        this.controls.appendChild(this.wholeWord.domNode)
        this.controls.appendChild(this.regex.domNode)
        this.domNode.addEventListener('keydown', (e) => this._onKeyDown(e))
      }
      this.domNode.appendChild(this.controls)
    }

    _onToggleChange(name, viaKeyboard) {
      if (!viaKeyboard) focusSafely(this.inputBox.input)
      this._emitOptions()
    }

    _emitOptions() {
      if (typeof this.options.onDidOptionChange === 'function') this.options.onDidOptionChange(this.optionsState())
      if (typeof this.options.onChange === 'function') this.options.onChange(this.optionsState())
    }

    _onKeyDown(e) {
      if (!this.showCommonFindToggles) return
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape') return
      const toggles = [this.caseSensitive.domNode, this.wholeWord.domNode, this.regex.domNode]
      const index = toggles.indexOf(this.doc.activeElement)
      if (index < 0) return
      if (e.key === 'Escape') {
        stop(e)
        toggles[index].blur()
        focusSafely(this.inputBox.input)
        return
      }
      const next = e.key === 'ArrowRight' ? (index + 1) % toggles.length : (index - 1 + toggles.length) % toggles.length
      stop(e)
      focusSafely(toggles[next])
    }

    optionsState() {
      return {
        caseSensitive: !!(this.caseSensitive && this.caseSensitive.checked),
        wholeWord: !!(this.wholeWord && this.wholeWord.checked),
        regex: !!(this.regex && this.regex.checked)
      }
    }

    get value() {
      return this.inputBox.value
    }

    set value(value) {
      this.inputBox.value = value
    }

    focus() {
      this.inputBox.focus()
    }

    dispose() {
      this.domNode.remove()
    }
  }

  // ---------------------------------------------------------------------------
  // IconLabel (iconLabel.ts + iconlabel.css)
  // ---------------------------------------------------------------------------
  class IconLabel {
    constructor(container, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.element = create(this.doc, 'div', 'monaco-icon-label')
      this.iconElement = null
      this.containerElement = create(this.doc, 'div', 'monaco-icon-label-container')
      this.nameContainer = create(this.doc, 'span', 'monaco-icon-name-container')
      this.containerElement.appendChild(this.nameContainer)
      this.element.appendChild(this.containerElement)
      this.descriptionContainer = null
      this.descriptionElement = null
      container.appendChild(this.element)
    }

    setIcon(icon, color) {
      if (this.iconElement) {
        this.iconElement.remove()
        this.iconElement = null
      }
      if (icon) {
        const classes = 'monaco-icon-label-iconpath codicon codicon-' + normalizeIconName(icon)
        this.iconElement = create(this.doc, 'span', classes)
        this.iconElement.setAttribute('aria-hidden', 'true')
        if (color) this.iconElement.style.color = color
        this.element.insertBefore(this.iconElement, this.containerElement)
      }
    }

    setLabel(label, description, options) {
      const opts = options || {}
      this.element.classList.toggle('bold', !!opts.bold)
      this.element.classList.toggle('italic', !!opts.italic)
      this.element.classList.toggle('strikethrough', !!opts.strikethrough)
      clearNode(this.nameContainer)
      const name = create(this.doc, 'a', 'label-name')
      name.textContent = label == null ? '' : String(label)
      if (opts.title) name.title = opts.title
      this.nameContainer.appendChild(name)
      if (description) {
        if (!this.descriptionContainer) {
          this.descriptionContainer = create(this.doc, 'span', 'monaco-icon-description-container')
          this.descriptionElement = create(this.doc, 'span', 'label-description')
          this.descriptionContainer.appendChild(this.descriptionElement)
          this.containerElement.appendChild(this.descriptionContainer)
        }
        this.descriptionElement.textContent = description
      } else if (this.descriptionContainer) {
        this.descriptionContainer.remove()
        this.descriptionContainer = null
        this.descriptionElement = null
      }
    }

    dispose() {
      this.element.remove()
    }
  }

  // ---------------------------------------------------------------------------
  // Context menu / Menu (menu.ts + contextview)
  // ---------------------------------------------------------------------------
  function getAnchorRect(anchor, doc) {
    if (!anchor) {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
    }
    if (typeof anchor.getBoundingClientRect === 'function') {
      const r = anchor.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    }
    if (typeof anchor.clientX === 'number' || typeof anchor.x === 'number') {
      const x = typeof anchor.clientX === 'number' ? anchor.clientX : anchor.x
      const y = typeof anchor.clientY === 'number' ? anchor.clientY : anchor.y
      return { left: x, top: y, right: x, bottom: y, width: 0, height: 0 }
    }
    if (typeof anchor.left === 'number' || typeof anchor.top === 'number') {
      const left = anchor.left || 0
      const top = anchor.top || 0
      const width = anchor.width || Math.max(0, (anchor.right || left) - left)
      const height = anchor.height || Math.max(0, (anchor.bottom || top) - top)
      return { left, top, right: anchor.right != null ? anchor.right : left + width, bottom: anchor.bottom != null ? anchor.bottom : top + height, width, height }
    }
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }

  class Menu {
    constructor(container, items, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.container = container
      this.context = this.options.context
      this.disposed = false
      this.focusedIndex = -1
      this.submenu = null
      this._submenuOpenTimer = null
      this._submenuCloseTimer = null
      this.items = buildMenuItems(items || [], this.options)

      container.classList.add('monaco-menu-container')
      container.setAttribute('role', 'presentation')
      this.menuElement = create(this.doc, 'div', 'monaco-menu')
      this.menuElement.setAttribute('role', 'presentation')
      container.appendChild(this.menuElement)

      this.actionBar = create(this.doc, 'div', 'monaco-action-bar vertical')
      this.actionBar.setAttribute('role', 'presentation')
      this.actionsList = create(this.doc, 'ul', 'actions-container')
      this.actionsList.setAttribute('role', 'menu')
      this.actionsList.setAttribute('aria-label', this.options.ariaLabel || 'Menu')
      this.actionsList.tabIndex = 0
      this.actionBar.appendChild(this.actionsList)
      this.menuElement.appendChild(this.actionBar)

      this._render()
      this._onKeyDown = (e) => this._handleKeyDown(e)
      this._onMouseLeave = () => {
        if (this.submenu) {
          this._scheduleSubmenuClose()
          return
        }
        if (this.focusedIndex >= 0) {
          this._setFocusedClass(this.focusedIndex, false)
          this.focusedIndex = -1
        }
      }
      this.menuElement.addEventListener('keydown', this._onKeyDown)
      this.menuElement.addEventListener('mouseleave', this._onMouseLeave)
    }

    _render() {
      clearNode(this.actionsList)
      this.items.forEach((item, index) => {
        this.actionsList.appendChild(this._renderItem(item, index))
      })
    }

    _renderItem(item, index) {
      const li = create(this.doc, 'li', 'action-item')
      li.setAttribute('role', 'presentation')
      li.dataset.index = String(index)
      if (isSeparator(item)) {
        li.classList.add('menu-separator')
        const sep = create(this.doc, 'a', 'action-label separator')
        sep.setAttribute('role', 'presentation')
        li.appendChild(sep)
        if (item.label) {
          li.classList.add('menu-header')
          const title = create(this.doc, 'span', 'menu-header-title')
          const text = create(this.doc, 'span')
          text.textContent = item.label
          title.appendChild(text)
          li.appendChild(title)
        }
        return li
      }

      const disabled = item.enabled === false
      const hasSubmenu = Array.isArray(item.actions) && item.actions.length > 0
      if (disabled) li.classList.add('disabled')
      const a = create(this.doc, 'a', 'action-menu-item')
      const hasCheck = item.checked !== undefined
      a.setAttribute('role', hasCheck ? 'menuitemcheckbox' : 'menuitem')
      if (hasCheck) a.setAttribute('aria-checked', item.checked ? 'true' : 'false')
      if (disabled) {
        a.classList.add('disabled')
        a.setAttribute('aria-disabled', 'true')
      }
      a.tabIndex = -1
      if (hasSubmenu) {
        a.classList.add('monaco-submenu-item')
        a.setAttribute('aria-haspopup', 'true')
        a.setAttribute('aria-expanded', 'false')
      }

      const check = create(this.doc, 'span', 'menu-item-check codicon codicon-menu-selection')
      check.setAttribute('role', 'none')
      a.appendChild(check)

      const label = create(this.doc, 'span', 'action-label')
      if (item.icon) {
        label.classList.add('icon')
        label.classList.add(...icons.classNameArray(item.icon))
      }
      if (item.class) {
        const parts = String(item.class).split(/\s+/).filter(Boolean)
        for (const part of parts) label.classList.add(part)
        if (parts.some((part) => /^codicon-/.test(part))) {
          label.classList.add('codicon', 'icon')
        }
      }
      label.textContent = icons.stripIcons(item.label || '')
      if (item.label && /\$\(/.test(String(item.label))) {
        label.textContent = icons.stripIcons(item.label)
      }
      a.appendChild(label)

      if (item.keybinding) {
        const kb = create(this.doc, 'span', 'keybinding')
        kb.textContent = item.keybinding
        a.appendChild(kb)
      }
      if (hasSubmenu) {
        const indicator = create(this.doc, 'span', 'submenu-indicator codicon codicon-menu-submenu')
        indicator.setAttribute('aria-hidden', 'true')
        a.appendChild(indicator)
      }
      if (hasCheck && item.checked) a.classList.add('checked')
      if (item.id) li.dataset.actionId = item.id
      if (item.danger) label.style.color = 'var(--vscode-errorForeground)'

      a.addEventListener('mousemove', () => {
        if (this.focusedIndex !== index) {
          this.focusItem(index)
          if (hasSubmenu && !disabled) {
            if (this.submenu) this.openSubmenu(index, false)
            else this._scheduleSubmenu(index)
          } else {
            this._closeSubmenu()
          }
        }
      })
      a.addEventListener('click', (e) => {
        stop(e)
        if (disabled) return
        if (hasSubmenu) this.openSubmenu(index, true)
        else this._activate(index)
      })
      a.addEventListener('contextmenu', (e) => stop(e))
      li.appendChild(a)
      return li
    }

    _setFocusedClass(index, focused) {
      const li = this.actionsList.children[index]
      if (!li) return
      li.classList.toggle('focused', focused)
    }

    focusItem(index) {
      if (this.disposed || index < 0 || index >= this.items.length) return
      if (this.focusedIndex >= 0 && this.focusedIndex !== index) this._setFocusedClass(this.focusedIndex, false)
      this.focusedIndex = index
      this._setFocusedClass(index, true)
    }

    _isSelectable(index) {
      const item = this.items[index]
      return !!item && !isSeparator(item) && item.enabled !== false
    }

    focusFirstEnabled() {
      for (let i = 0; i < this.items.length; i++) {
        if (this._isSelectable(i)) {
          this.focusItem(i)
          return
        }
      }
    }

    focusLastEnabled() {
      for (let i = this.items.length - 1; i >= 0; i--) {
        if (this._isSelectable(i)) {
          this.focusItem(i)
          return
        }
      }
    }

    focusNext() {
      const count = this.items.length
      for (let step = 1; step <= count; step++) {
        const i = (this.focusedIndex + step + count) % count
        if (this._isSelectable(i)) {
          this.focusItem(i)
          return
        }
      }
    }

    focusPrevious() {
      const count = this.items.length
      for (let step = 1; step <= count; step++) {
        const i = (this.focusedIndex - step + count * 2) % count
        if (this._isSelectable(i)) {
          this.focusItem(i)
          return
        }
      }
    }

    _activate(index) {
      const item = this.items[index]
      if (!item || isSeparator(item) || item.enabled === false) return
      const runner = this.options.onAction
      const closeAll = () => {
        if (typeof this.options.onCloseRequest === 'function') this.options.onCloseRequest()
        else if (typeof this.options.onEscape === 'function') this.options.onEscape()
      }
      closeAll()
      if (typeof runner === 'function') runner(item, this.context)
      else if (typeof item.run === 'function') item.run(item, this.context)
    }

    _handleKeyDown(e) {
      const key = e.key
      if (key === 'Tab') {
        stop(e)
        return
      }
      if (key === 'ArrowDown') {
        stop(e)
        this.focusNext()
      } else if (key === 'ArrowUp') {
        stop(e)
        this.focusPrevious()
      } else if (key === 'Home') {
        stop(e)
        this.focusFirstEnabled()
      } else if (key === 'End') {
        stop(e)
        this.focusLastEnabled()
      } else if (key === 'Enter' || key === ' ') {
        if (this.focusedIndex < 0) return
        stop(e)
        const item = this.items[this.focusedIndex]
        if (item && Array.isArray(item.actions) && item.actions.length) this.openSubmenu(this.focusedIndex, true)
        else this._activate(this.focusedIndex)
      } else if (key === 'ArrowRight') {
        if (this.focusedIndex < 0) return
        const item = this.items[this.focusedIndex]
        if (item && Array.isArray(item.actions) && item.actions.length) {
          stop(e)
          this.openSubmenu(this.focusedIndex, true)
        }
      } else if (key === 'ArrowLeft') {
        if (this.options.isSubmenu) {
          stop(e)
          const back = this.focusedIndex
          this._closeSubmenu()
          if (typeof this.options.onSubmenuBack === 'function') this.options.onSubmenuBack()
          if (back >= 0) {
            /* keep parent focus */
          }
        }
      } else if (key === 'Escape') {
        stop(e)
        if (typeof this.options.onEscape === 'function') this.options.onEscape()
        else if (typeof this.options.onCloseRequest === 'function') this.options.onCloseRequest()
      }
    }

    _scheduleSubmenu(index) {
      this._cancelSubmenuTimers()
      const delay = this.options.submenuDelay != null ? this.options.submenuDelay : 250
      this._submenuOpenTimer = setTimeout(() => {
        this._submenuOpenTimer = null
        if (!this.disposed && this.focusedIndex === index) this.openSubmenu(index, false)
      }, delay)
    }

    _scheduleSubmenuClose() {
      if (this._submenuCloseTimer) clearTimeout(this._submenuCloseTimer)
      this._submenuCloseTimer = setTimeout(() => {
        this._submenuCloseTimer = null
        if (!this.disposed && this.submenu) this._closeSubmenu()
      }, this.options.submenuCloseDelay != null ? this.options.submenuCloseDelay : 300)
    }

    _cancelSubmenuTimers() {
      if (this._submenuOpenTimer) {
        clearTimeout(this._submenuOpenTimer)
        this._submenuOpenTimer = null
      }
      if (this._submenuCloseTimer) {
        clearTimeout(this._submenuCloseTimer)
        this._submenuCloseTimer = null
      }
    }

    openSubmenu(index, focusFirst) {
      const item = this.items[index]
      if (!item || !Array.isArray(item.actions) || !item.actions.length) return
      this._cancelSubmenuTimers()
      this._closeSubmenu()
      const li = this.actionsList.children[index]
      const anchor = li ? li.querySelector('.action-menu-item') : null
      if (!anchor) return
      const submenuContainer = create(this.doc, 'div', 'context-view monaco-menu-container monaco-submenu menubar-menu-items-holder')
      submenuContainer.style.position = 'fixed'
      submenuContainer.style.zIndex = '2576'
      submenuContainer.style.visibility = 'hidden'
      const host = this.options.host || this.container
      host.appendChild(submenuContainer)
      const subMenu = new Menu(submenuContainer, item.actions, {
        context: this.context,
        ariaLabel: item.label,
        groupTitles: this.options.groupTitles,
        getGroupTitle: this.options.getGroupTitle,
        isSubmenu: true,
        host,
        submenuDelay: this.options.submenuDelay,
        submenuCloseDelay: this.options.submenuCloseDelay,
        onAction: this.options.onAction
          ? this.options.onAction
          : (subItem, ctx) => {
              if (typeof subItem.run === 'function') subItem.run(subItem, ctx)
            },
        onCloseRequest: () => {
          if (typeof this.options.onCloseRequest === 'function') this.options.onCloseRequest()
          else this.close()
        },
        onEscape: () => {
          if (typeof this.options.onEscape === 'function') this.options.onEscape()
          else this.close()
        }
      })
      anchor.setAttribute('aria-expanded', 'true')

      const r = getAnchorRect(anchor, this.doc)
      const win = this.doc.defaultView || { innerWidth: 1024, innerHeight: 768 }
      const w = submenuContainer.offsetWidth || 0
      const h = submenuContainer.offsetHeight || 0
      let left = r.right
      if (left + w > win.innerWidth) left = Math.max(0, r.left - w)
      let top = r.top - 4
      if (top + h > win.innerHeight) top = Math.max(0, win.innerHeight - h)
      submenuContainer.style.left = Math.round(left) + 'px'
      submenuContainer.style.top = Math.round(top) + 'px'
      submenuContainer.style.visibility = 'visible'

      submenuContainer.addEventListener('mouseenter', () => {
        if (this._submenuCloseTimer) {
          clearTimeout(this._submenuCloseTimer)
          this._submenuCloseTimer = null
        }
      })
      submenuContainer.addEventListener('mouseleave', () => this._scheduleSubmenuClose())

      this.submenu = { container: submenuContainer, menu: subMenu, index, anchor }
      if (focusFirst) {
        subMenu.focusFirstEnabled()
        focusSafely(subMenu.actionsList)
      }
    }

    _closeSubmenu() {
      if (!this.submenu) return
      const current = this.submenu
      this.submenu = null
      try {
        current.anchor.setAttribute('aria-expanded', 'false')
      } catch (_) {
        /* ignore */
      }
      try {
        current.menu.dispose()
      } catch (_) {
        /* ignore */
      }
      current.container.remove()
    }

    focusFirst() {
      this.focusFirstEnabled()
    }

    close() {
      if (typeof this.options.onCloseRequest === 'function') this.options.onCloseRequest()
      else this.dispose()
    }

    dispose() {
      if (this.disposed) return
      this.disposed = true
      this._cancelSubmenuTimers()
      this._closeSubmenu()
      this.menuElement.removeEventListener('keydown', this._onKeyDown)
      this.menuElement.removeEventListener('mouseleave', this._onMouseLeave)
      this.menuElement.remove()
    }
  }

  function showContextMenu(options) {
    const opts = options || {}
    const anchor = opts.anchor
    const doc = opts.document || docOf(anchor)
    const host = opts.container || doc.body
    const wrapper = create(doc, 'div', 'context-view fixed monaco-menu-container')
    wrapper.style.position = 'fixed'
    wrapper.style.zIndex = String(opts.zIndex || 2575)
    wrapper.style.visibility = 'hidden'
    host.appendChild(wrapper)

    let closed = false
    const controller = {
      element: wrapper,
      menu: null,
      close: null,
      _anchor: anchor
    }

    const menu = new Menu(wrapper, opts.items || opts.actions || [], {
      context: opts.context,
      ariaLabel: opts.ariaLabel || 'Menu',
      groupTitles: opts.groupTitles,
      getGroupTitle: opts.getGroupTitle,
      submenuDelay: opts.submenuDelay,
      submenuCloseDelay: opts.submenuCloseDelay,
      addPrimaryActionToDropdown: opts.addPrimaryActionToDropdown,
      host,
      onAction: opts.onAction,
      onCloseRequest: () => controller.close(),
      onEscape: () => controller.close()
    })
    controller.menu = menu

    const rect = getAnchorRect(anchor, doc)
    const win = doc.defaultView
    const vw = (win && win.innerWidth) || 1024
    const vh = (win && win.innerHeight) || 768
    const w = wrapper.offsetWidth || 0
    const h = wrapper.offsetHeight || 0
    let left = rect.left
    let top = rect.bottom
    let alignRight = false
    let alignTop = false
    if (left + w > vw) {
      left = Math.max(0, rect.right - w)
      alignRight = true
    }
    if (top + h > vh && rect.top - h >= 0) {
      top = Math.max(0, rect.top - h)
      alignTop = true
    }
    wrapper.classList.toggle('right', alignRight)
    wrapper.classList.toggle('top', alignTop)
    wrapper.style.left = Math.round(left) + 'px'
    wrapper.style.top = Math.round(top) + 'px'
    wrapper.style.visibility = 'visible'

    const onMouseDown = (e) => {
      if (!wrapper.contains(e.target)) controller.close()
    }
    const onDocKeyDown = (e) => {
      if (e.key === 'Escape') {
        stop(e)
        controller.close()
      }
    }
    const onBlur = () => controller.close()
    doc.addEventListener('mousedown', onMouseDown, true)
    doc.addEventListener('keydown', onDocKeyDown, true)
    if (win && win.addEventListener) {
      win.addEventListener('blur', onBlur)
      win.addEventListener('resize', onBlur)
    }

    controller.close = () => {
      if (closed) return
      closed = true
      doc.removeEventListener('mousedown', onMouseDown, true)
      doc.removeEventListener('keydown', onDocKeyDown, true)
      if (win && win.removeEventListener) {
        win.removeEventListener('blur', onBlur)
        win.removeEventListener('resize', onBlur)
      }
      menu.dispose()
      wrapper.remove()
      if (typeof opts.onHide === 'function') opts.onHide()
    }

    focusSafely(menu.actionsList)
    return controller
  }

  // ---------------------------------------------------------------------------
  // RangeMap (direct port of list/rangeMap.ts) + VirtualList with row recycling
  // ---------------------------------------------------------------------------
  function rangeIntersect(a, b) {
    const start = Math.max(a.start, b.start)
    const end = Math.min(a.end, b.end)
    return { start, end }
  }

  function rangeIsEmpty(r) {
    return r.start >= r.end
  }

  function groupIntersect(range, groups) {
    const result = []
    for (const r of groups) {
      if (range.start >= r.range.end) continue
      if (range.end < r.range.start) break
      const intersection = rangeIntersect(range, r.range)
      if (rangeIsEmpty(intersection)) continue
      result.push({ range: intersection, size: r.size })
    }
    return result
  }

  function shiftRange(range, much) {
    return { start: range.start + much, end: range.end + much }
  }

  function consolidate(groups) {
    const result = []
    let previous = null
    for (const group of groups) {
      const start = group.range.start
      const end = group.range.end
      const size = group.size
      if (previous && size === previous.size) {
        previous.range.end = end
        continue
      }
      previous = { range: { start, end }, size }
      result.push(previous)
    }
    return result
  }

  function concatGroups(...groups) {
    return consolidate(groups.reduce((acc, g) => acc.concat(g), []))
  }

  class RangeMap {
    constructor(topPadding) {
      this.groups = []
      this._paddingTop = topPadding || 0
      this._size = this._paddingTop
    }

    get paddingTop() {
      return this._paddingTop
    }

    set paddingTop(value) {
      this._size = this._size + value - this._paddingTop
      this._paddingTop = value
    }

    splice(index, deleteCount, items) {
      const added = items || []
      const diff = added.length - deleteCount
      const before = groupIntersect({ start: 0, end: index }, this.groups)
      const after = groupIntersect({ start: index + deleteCount, end: Number.POSITIVE_INFINITY }, this.groups).map((g) => ({
        range: shiftRange(g.range, diff),
        size: g.size
      }))
      const middle = added.map((item, i) => ({ range: { start: index + i, end: index + i + 1 }, size: item.size }))
      this.groups = concatGroups(before, middle, after)
      this._size = this._paddingTop + this.groups.reduce((total, g) => total + g.size * (g.range.end - g.range.start), 0)
    }

    get count() {
      const len = this.groups.length
      if (!len) return 0
      return this.groups[len - 1].range.end
    }

    get size() {
      return this._size
    }

    indexAt(position) {
      if (position < 0) return -1
      if (position < this._paddingTop) return 0
      let index = 0
      let size = this._paddingTop
      for (const group of this.groups) {
        const count = group.range.end - group.range.start
        const newSize = size + count * group.size
        if (position < newSize) return index + Math.floor((position - size) / group.size)
        index += count
        size = newSize
      }
      return index
    }

    indexAfter(position) {
      return Math.min(this.indexAt(position) + 1, this.count)
    }

    positionAt(index) {
      if (index < 0) return -1
      let position = 0
      let count = 0
      for (const group of this.groups) {
        const groupCount = group.range.end - group.range.start
        const newCount = count + groupCount
        if (index < newCount) return this._paddingTop + position + (index - count) * group.size
        position += groupCount * group.size
        count = newCount
      }
      return -1
    }
  }

  class VirtualList {
    constructor(container, options) {
      this.options = options || {}
      this.doc = docOf(container)
      this.domNode = create(this.doc, 'div', 'monaco-list mouse-support selection-single')
      if (this.options.role !== false) this.domNode.setAttribute('role', this.options.role || 'list')
      if (this.options.ariaLabel) this.domNode.setAttribute('aria-label', this.options.ariaLabel)
      this.scrollable = create(this.doc, 'div', 'monaco-scrollable-element')
      this.rowsContainer = create(this.doc, 'div', 'monaco-list-rows')
      this.scrollable.appendChild(this.rowsContainer)
      this.domNode.appendChild(this.scrollable)
      container.appendChild(this.domNode)
      this.rangeMap = new RangeMap()
      this.items = []
      this.heights = []
      this.rendered = new Map()
      this.rowPool = []
      this.selection = new Set()
      this.focusedIndex = -1
      this.stats = { createdRows: 0, recycledRows: 0 }
      this._onScroll = () => this.renderVisible()
      this.scrollable.addEventListener('scroll', this._onScroll)
      this._onClick = (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.monaco-list-row') : null
        if (!row || !this.rowsContainer.contains(row)) return
        const index = Number(row.dataset.index)
        if (Number.isFinite(index) && typeof this.options.onRowClick === 'function') {
          this.options.onRowClick(index, e, this.items[index])
        }
      }
      this._onContextMenu = (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.monaco-list-row') : null
        if (!row || !this.rowsContainer.contains(row)) return
        const index = Number(row.dataset.index)
        if (Number.isFinite(index) && typeof this.options.onRowContextMenu === 'function') {
          this.options.onRowContextMenu(index, e, this.items[index])
        }
      }
      this._onKeyDown = (e) => {
        if (typeof this.options.onKeyDown === 'function') this.options.onKeyDown(e)
      }
      this.rowsContainer.addEventListener('click', this._onClick)
      this.rowsContainer.addEventListener('contextmenu', this._onContextMenu)
      this.domNode.addEventListener('keydown', this._onKeyDown)
      this.rowsContainer.style.height = '0px'
    }

    setItems(items, getHeight) {
      const oldCount = this.rangeMap.count
      this.items = Array.isArray(items) ? items : []
      this._getHeight = getHeight || this._getHeight
      const rowHeight = this.options.rowHeight != null ? this.options.rowHeight : 22
      this.heights = this.items.map((item, index) => {
        if (typeof this._getHeight === 'function') return this._getHeight(item, index)
        if (typeof rowHeight === 'function') return rowHeight(item, index)
        return rowHeight
      })
      this.rangeMap.splice(0, oldCount, this.heights.map((size) => ({ size })))
      this.rowsContainer.style.height = this.rangeMap.size + 'px'
      for (const [, row] of this.rendered) {
        row.remove()
        this.rowPool.push(row)
      }
      this.rendered.clear()
      this.renderVisible()
    }

    getViewportHeight() {
      if (typeof this.options.getViewportHeight === 'function') return this.options.getViewportHeight()
      if (typeof this.options.viewportHeight === 'number') return this.options.viewportHeight
      return this.scrollable.clientHeight || 0
    }

    renderVisible() {
      if (this.disposed) return
      const total = this.items.length
      if (!total) {
        for (const [, row] of this.rendered) {
          row.remove()
          this.rowPool.push(row)
        }
        this.rendered.clear()
        this.rowsContainer.style.height = '0px'
        return
      }
      const viewportHeight = this.getViewportHeight()
      const scrollTop = this.scrollable.scrollTop || 0
      let first
      let last
      if (!viewportHeight || viewportHeight <= 0) {
        first = 0
        last = total - 1
      } else {
        const overscan = this.options.overscan != null ? this.options.overscan : 2
        first = Math.max(0, this.rangeMap.indexAt(scrollTop) - overscan)
        last = Math.min(total - 1, this.rangeMap.indexAt(scrollTop + viewportHeight) + overscan)
      }
      for (const [index, row] of Array.from(this.rendered.entries())) {
        if (index < first || index > last) {
          this.rendered.delete(index)
          row.remove()
          this.rowPool.push(row)
        }
      }
      for (let index = first; index <= last; index++) {
        let row = this.rendered.get(index)
        if (!row) {
          if (this.rowPool.length) {
            row = this.rowPool.pop()
            this.stats.recycledRows++
          } else {
            row = create(this.doc, 'div', 'monaco-list-row')
            this.stats.createdRows++
          }
          this.rendered.set(index, row)
          this.rowsContainer.appendChild(row)
        }
        this._renderRow(row, index, this.items[index])
      }
      this.rowsContainer.style.height = this.rangeMap.size + 'px'
    }

    _renderRow(row, index, item) {
      clearNode(row)
      row.className = 'monaco-list-row'
      row.style.top = this.rangeMap.positionAt(index) + 'px'
      row.style.height = this.heights[index] + 'px'
      row.dataset.index = String(index)
      row.setAttribute('role', this.options.rowRole || 'treeitem')
      row.setAttribute('aria-selected', String(this.selection.has(index)))
      row.removeAttribute('aria-expanded')
      row.removeAttribute('aria-level')
      row.removeAttribute('aria-label')
      row.removeAttribute('aria-busy')
      if (this.selection.has(index)) row.classList.add('selected')
      if (index === this.focusedIndex) row.classList.add('focused')
      if (typeof this.options.renderRow === 'function') {
        this.options.renderRow(row, index, item, this)
      }
    }

    rerenderRow(index) {
      const row = this.rendered.get(index)
      if (row) this._renderRow(row, index, this.items[index])
    }

    setSelection(indices) {
      const list = Array.isArray(indices) ? indices : indices == null ? [] : [indices]
      this.selection = new Set(list)
      for (const [index, row] of this.rendered) {
        const selected = this.selection.has(index)
        row.classList.toggle('selected', selected)
        row.setAttribute('aria-selected', String(selected))
      }
    }

    setFocused(index) {
      this.focusedIndex = index
      for (const [i, row] of this.rendered) row.classList.toggle('focused', i === index)
    }

    updateHeight(index, height) {
      if (index < 0 || index >= this.items.length) return
      this.heights[index] = height
      this.rangeMap.splice(index, 1, [{ size: height }])
      this.rowsContainer.style.height = this.rangeMap.size + 'px'
      this.renderVisible()
    }

    scrollToIndex(index) {
      const position = this.rangeMap.positionAt(index)
      if (position >= 0) this.scrollable.scrollTop = position
      this.renderVisible()
    }

    layout() {
      this.renderVisible()
    }

    getRenderedIndexes() {
      return Array.from(this.rendered.keys()).sort((a, b) => a - b)
    }

    getRowElement(index) {
      return this.rendered.get(index) || null
    }

    dispose() {
      this.disposed = true
      this.scrollable.removeEventListener('scroll', this._onScroll)
      this.rowsContainer.removeEventListener('click', this._onClick)
      this.rowsContainer.removeEventListener('contextmenu', this._onContextMenu)
      this.domNode.removeEventListener('keydown', this._onKeyDown)
      this.domNode.remove()
    }
  }

  // ---------------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------------
  UI.primitives = {
    create,
    clearNode,
    focusSafely,
    normalizeIconName,
    SEPARATOR_ID,
    separator,
    isSeparator,
    parseGroup,
    sortMenuItems,
    buildMenuItems,
    cleanMenuActions,
    ActionBar,
    Toolbar,
    Button,
    ButtonWithDropdown,
    ProgressBar,
    Toggle,
    Checkbox,
    InputBox,
    FindInput,
    IconLabel,
    Menu,
    showContextMenu,
    RangeMap,
    VirtualList,
    getAnchorRect
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
