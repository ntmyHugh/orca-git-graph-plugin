// Theme/token bridge for the P3 Git Graph UI: maps Orca host tokens (--orca-*)
// and VSCode webview tokens (--vscode-*) to the CSS variables consumed by the
// mhutchie-derived styles, and keeps light/dark fallback classes in sync.
// The VSCode token naming convention is referenced from references/vscode-ui/
// (MIT); no code is copied from mhutchie >= 1.5.0.

import { DEFAULT_PALETTE } from './helpers'

export type ColorScheme = 'light' | 'dark'

export interface ThemeBridgeOptions {
  onSchemeChange?: (scheme: ColorScheme) => void
}

function parseColorLuminance(value: string): number | null {
  const raw = String(value || '').trim()
  if (!raw) return null
  let r: number
  let g: number
  let b: number
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw)
  if (hex) {
    let h = hex[1]
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    r = parseInt(h.slice(0, 2), 16)
    g = parseInt(h.slice(2, 4), 16)
    b = parseInt(h.slice(4, 6), 16)
  } else {
    const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(raw)
    if (!rgb) return null
    r = Number(rgb[1])
    g = Number(rgb[2])
    b = Number(rgb[3])
  }
  if (![r, g, b].every((n) => Number.isFinite(n))) return null
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

function readResolvedToken(doc: Document, value: string): string {
  // In a browser getComputedStyle resolves var() chains; in jsdom it may not.
  try {
    const resolved = doc.defaultView?.getComputedStyle(doc.documentElement).getPropertyValue(value)
    if (resolved && resolved.trim()) return resolved.trim()
  } catch {
    /* best effort */
  }
  return ''
}

/** Detects the active scheme from VSCode/Orca classes, host background tokens, then media query. */
export function detectColorScheme(doc: Document, win: Window): ColorScheme {
  const root = doc.documentElement
  if (root.classList.contains('dark') || root.classList.contains('vscode-dark')) return 'dark'
  if (root.classList.contains('light') || root.classList.contains('vscode-light')) return 'light'
  const dataTheme = root.dataset ? root.dataset.theme || root.getAttribute('data-theme') : ''
  if (dataTheme === 'dark') return 'dark'
  if (dataTheme === 'light') return 'light'
  const bg =
    readResolvedToken(doc, '--orca-background') ||
    readResolvedToken(doc, '--vscode-editor-background') ||
    root.style.getPropertyValue('--orca-background') ||
    root.style.getPropertyValue('--vscode-editor-background')
  const lum = parseColorLuminance(bg)
  if (lum !== null) return lum < 0.45 ? 'dark' : 'light'
  try {
    const mq = win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)')
    if (mq && mq.matches) return 'dark'
  } catch {
    /* best effort */
  }
  return 'light'
}

export function applyThemeScheme(doc: Document, scheme: ColorScheme): void {
  const root = doc.documentElement
  root.classList.toggle('gg-dark', scheme === 'dark')
  root.classList.toggle('gg-light', scheme === 'light')
  root.setAttribute('data-gg-theme', scheme)
}

/** Applies the graph palette as --git-graph-colorN variables and [data-color] rules. */
export function applyGraphPalette(doc: Document, palette?: string[] | null): string[] {
  const colors = palette && palette.length ? palette.slice() : DEFAULT_PALETTE.slice()
  const root = doc.documentElement
  let colorVars = ''
  let colorParams = ''
  for (let i = 0; i < colors.length; i++) {
    const value = /^#[0-9a-fA-F]{6}$/.test(colors[i]) ? colors[i] : DEFAULT_PALETTE[i % DEFAULT_PALETTE.length]
    colorVars += '--git-graph-color' + i + ':' + value + '; '
    colorParams += '[data-color="' + i + '"]{--git-graph-color:var(--git-graph-color' + i + ');} '
  }
  root.setAttribute('style', mergeRootStyle(root.getAttribute('style') || '', colorVars))
  let style = doc.getElementById('gitGraphColorParams')
  if (!style) {
    style = doc.createElement('style')
    style.id = 'gitGraphColorParams'
    const head = doc.head || doc.documentElement
    head.appendChild(style)
  }
  style.textContent = colorParams
  return colors
}

function mergeRootStyle(existing: string, additions: string): string {
  let next = existing
  for (const declaration of additions.split(';')) {
    const idx = declaration.indexOf(':')
    if (idx === -1) continue
    const name = declaration.slice(0, idx).trim()
    const value = declaration.slice(idx + 1).trim()
    if (!name) continue
    const re = new RegExp('(^|;)\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:[^;]*', 'g')
    next = next.replace(re, '$1')
    next += (next.trim() && !next.trim().endsWith(';') ? ';' : '') + name + ':' + value + ';'
  }
  return next.trim()
}

export function installThemeBridge(
  doc: Document,
  win: Window,
  frame: { on?: (event: string, handler: (payload: { colorScheme?: string }) => void) => unknown } | null | undefined,
  options: ThemeBridgeOptions = {}
): () => void {
  const apply = (scheme?: ColorScheme): void => {
    const next = scheme || detectColorScheme(doc, win)
    applyThemeScheme(doc, next)
    options.onSchemeChange?.(next)
  }
  apply()
  const disposers: (() => void)[] = []
  if (frame && typeof frame.on === 'function') {
    try {
      const disposable = frame.on('theme', (payload) => {
        if (payload && (payload.colorScheme === 'dark' || payload.colorScheme === 'light')) {
          apply(payload.colorScheme)
        } else {
          apply()
        }
      })
      if (disposable && typeof (disposable as { dispose?: () => void }).dispose === 'function') {
        disposers.push(() => (disposable as { dispose: () => void }).dispose())
      }
    } catch {
      /* older frames */
    }
  }
  try {
    const mq = win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)')
    if (mq && typeof mq.addEventListener === 'function') {
      const listener = (): void => apply()
      mq.addEventListener('change', listener)
      disposers.push(() => mq.removeEventListener('change', listener))
    }
  } catch {
    /* best effort */
  }
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* best effort */
      }
    }
  }
}
