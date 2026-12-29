/*---------------------------------------------------------------------------------------------
 *  Codicon label helpers — ported from Microsoft VSCode 1.151.1 (MIT):
 *    src/vs/base/browser/ui/iconLabel/iconLabels.ts
 *    src/vs/base/common/iconLabels.ts
 *  See references/vscode-ui/SOURCE.md and THIRD_PARTY_NOTICES.md.
 *--------------------------------------------------------------------------------------------*/
(function (root) {
  'use strict'

  const UI = (root.UINext = root.UINext || {})

  // Matches `$(name)` and `$(name~spin)`; a leading backslash escapes the token.
  const LABEL_WITH_ICONS = /(\\)?\$\(([a-zA-Z0-9-]+)(?:~([a-zA-Z0-9-]+))?\)/g

  function normalizeIconName(name) {
    return String(name == null ? '' : name).replace(/^codicon-/, '')
  }

  function iconClasses(name, modifier) {
    if (!name) return []
    const normalized = String(name).replace(/^codicon\s+/, '').replace(/^codicon-/, '')
    const classes = ['codicon']
    for (const part of normalized.split(/\s+/)) {
      if (!part) continue
      if (part === 'codicon' || part.startsWith('codicon-')) classes.push(part)
      else classes.push('codicon-' + part)
    }
    if (modifier) classes.push('codicon-modifier-' + modifier)
    return classes
  }

  // ThemeIcon.asClassNameArray equivalent: ['codicon', 'codicon-sync', 'codicon-modifier-spin'].
  function classNameArray(name, modifier) {
    return iconClasses(name, modifier)
  }

  function iconClassName(name, modifier) {
    return iconClasses(name, modifier).join(' ')
  }

  function createIcon(name, modifier, doc) {
    const ownerDocument = doc || root.document
    const span = ownerDocument.createElement('span')
    span.classList.add(...iconClasses(name, modifier))
    span.setAttribute('aria-hidden', 'true')
    return span
  }

  // Port of renderLabelWithIcons(): returns Array<string | HTMLSpanElement>.
  function renderLabelWithIcons(text, doc) {
    const ownerDocument = doc || root.document
    const source = String(text == null ? '' : text)
    const elements = []
    let textStart = 0
    let textStop = 0
    LABEL_WITH_ICONS.lastIndex = 0
    let match
    while ((match = LABEL_WITH_ICONS.exec(source)) !== null) {
      textStop = match.index || 0
      if (textStart < textStop) {
        elements.push(source.substring(textStart, textStop))
      }
      textStart = (match.index || 0) + match[0].length
      const escaped = match[1]
      const icon = match[2]
      const modifier = match[3]
      elements.push(escaped ? match[0].substring(1) : createIcon(icon, modifier, ownerDocument))
    }
    if (textStart < source.length) {
      elements.push(source.substring(textStart))
    }
    return elements
  }

  // Replaces a node's children with icon-parsed content (VSCode dom.reset + renderLabelWithIcons).
  function setIconLabel(element, text, doc) {
    while (element.firstChild) element.removeChild(element.firstChild)
    const ownerDocument = doc || element.ownerDocument || root.document
    for (const part of renderLabelWithIcons(text, ownerDocument)) {
      if (typeof part === 'string') {
        const span = ownerDocument.createElement('span')
        span.textContent = part
        element.appendChild(span)
      } else {
        element.appendChild(part)
      }
    }
    return element
  }

  function stripIcons(text) {
    return String(text == null ? '' : text)
      .replace(LABEL_WITH_ICONS, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function getCodiconAriaLabel(text) {
    return stripIcons(text)
  }

  function iconExists(name) {
    return !!name && typeof root.document !== 'undefined'
  }

  UI.icons = {
    LABEL_WITH_ICONS,
    normalizeIconName,
    iconClasses,
    iconClassName,
    classNameArray,
    createIcon,
    renderLabelWithIcons,
    setIconLabel,
    stripIcons,
    getCodiconAriaLabel,
    iconExists
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
