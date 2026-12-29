import * as monaco from 'monaco-editor/editor/editor.api.js'

const THEME_NAME = 'orca-git-diff'
const FALLBACK_LIGHT = {
  background: '#ffffff',
  foreground: '#171717',
  card: '#ffffff',
  cardForeground: '#171717',
  popover: '#ffffff',
  popoverForeground: '#171717',
  muted: '#f5f5f5',
  mutedForeground: '#737373',
  border: '#e5e5e5',
  accent: '#f5f5f5',
  primary: '#171717',
  primaryForeground: '#ffffff',
  destructive: '#c85858',
  ring: '#171717',
  input: '#e5e5e5'
}
const FALLBACK_DARK = {
  background: '#171717',
  foreground: '#fafafa',
  card: '#171717',
  cardForeground: '#fafafa',
  popover: '#171717',
  popoverForeground: '#fafafa',
  muted: '#262626',
  mutedForeground: '#a3a3a3',
  border: '#333333',
  accent: '#262626',
  primary: '#fafafa',
  primaryForeground: '#171717',
  destructive: '#c85858',
  ring: '#d4d4d4',
  input: '#333333'
}

function hexFromRgba(rgba: number[], fallback: string): string {
  if (rgba.length < 4 || rgba[3] === 0) return fallback
  return (
    '#' +
    rgba
      .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0'))
      .join('')
  )
}

function palette() {
  const darkByClass = document.documentElement.classList.contains('dark')
  const darkByMedia = window.matchMedia('(prefers-color-scheme: dark)').matches
  const dark = document.documentElement.classList.contains('light') ? false : darkByClass || darkByMedia
  const fallback = dark ? FALLBACK_DARK : FALLBACK_LIGHT
  const probe = document.createElement('span')
  probe.hidden = true
  probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;'
  document.body.appendChild(probe)
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  const read = (variable: string, fallbackValue: string): string => {
    if (!context) return fallbackValue
    probe.style.color = `var(${variable}, ${fallbackValue})`
    const computed = getComputedStyle(probe).color
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = '#000000'
    context.fillStyle = computed
    context.fillRect(0, 0, 1, 1)
    return hexFromRgba(Array.from(context.getImageData(0, 0, 1, 1).data), fallbackValue)
  }
  try {
    const background = read('--orca-background', fallback.background)
    const foreground = read('--orca-foreground', fallback.foreground)
    // Background luminance handles custom light/dark Orca themes without a class.
    const channels = [1, 3, 5].map((index) => parseInt(background.slice(index, index + 2), 16) / 255)
    const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
    const isDark = luminance < 0.5
    const useFallback = isDark ? FALLBACK_DARK : FALLBACK_LIGHT
    return {
      dark: isDark,
      background,
      foreground,
      card: read('--orca-card', useFallback.card),
      cardForeground: read('--orca-card-foreground', useFallback.cardForeground),
      popover: read('--orca-popover', useFallback.popover),
      popoverForeground: read('--orca-popover-foreground', useFallback.popoverForeground),
      muted: read('--orca-muted', useFallback.muted),
      mutedForeground: read('--orca-muted-foreground', useFallback.mutedForeground),
      border: read('--orca-border', useFallback.border),
      accent: read('--orca-accent', useFallback.accent),
      primary: read('--orca-primary', useFallback.primary),
      primaryForeground: read('--orca-primary-foreground', useFallback.primaryForeground),
      destructive: read('--orca-destructive', useFallback.destructive),
      ring: read('--orca-ring', useFallback.ring),
      input: read('--orca-input', useFallback.input),
      added: isDark ? '#58b89b' : '#389577',
      removed: isDark ? '#e06c75' : '#c85858',
      diffAdded: isDark ? '#3fb950' : '#4c9a4c',
      diffRemoved: isDark ? '#f85149' : '#c85858'
    }
  } finally {
    probe.remove()
  }
}

const alpha = (color: string, opacity: number): string =>
  color.slice(0, 7) +
  Math.round(Math.max(0, Math.min(1, opacity)) * 255)
    .toString(16)
    .padStart(2, '0')

function applyTheme(): () => void {
  let lastKey = ''
  const update = () => {
    const p = palette()
    const key = JSON.stringify(p)
    if (key === lastKey) return
    lastKey = key
    const dark = p.dark
    monaco.editor.defineTheme(THEME_NAME, {
      base: dark ? 'vs-dark' : 'vs',
      inherit: true,
      rules: [
        { token: '', foreground: p.foreground.slice(1, 7) },
        { token: 'comment', foreground: p.mutedForeground.slice(1, 7), fontStyle: 'italic' },
        { token: 'keyword', foreground: p.removed.slice(1, 7) },
        { token: 'string', foreground: p.added.slice(1, 7) },
        { token: 'number', foreground: p.primary.slice(1, 7) },
        { token: 'constant', foreground: p.primary.slice(1, 7) },
        { token: 'type.identifier', foreground: p.primary.slice(1, 7) },
        { token: 'type', foreground: p.primary.slice(1, 7) },
        { token: 'key', foreground: p.primary.slice(1, 7) },
        { token: 'delimiter', foreground: p.foreground.slice(1, 7) },
        { token: 'operator', foreground: p.foreground.slice(1, 7) }
      ],
      colors: {
        'editor.background': p.background,
        'editor.foreground': p.foreground,
        'editorGutter.background': p.background,
        'editorLineNumber.foreground': p.mutedForeground,
        'editorLineNumber.activeForeground': p.foreground,
        'editorCursor.foreground': p.primary,
        'editor.selectionBackground': p.accent,
        'editor.inactiveSelectionBackground': alpha(p.primary, 0.12),
        'editor.lineHighlightBackground': alpha(p.primary, 0.05),
        'editor.lineHighlightBorder': '#00000000',
        'editorWhitespace.foreground': alpha(p.mutedForeground, 0.45),
        'editorIndentGuide.background1': p.border,
        'editorIndentGuide.activeBackground1': p.mutedForeground,
        focusBorder: p.ring,
        'editorWidget.background': p.card,
        'editorWidget.foreground': p.cardForeground,
        'editorWidget.border': p.border,
        'editorHoverWidget.background': p.popover,
        'editorHoverWidget.foreground': p.popoverForeground,
        'editorHoverWidget.border': p.border,
        'input.background': p.input,
        'input.foreground': p.foreground,
        'input.border': p.border,
        'button.background': p.primary,
        'button.foreground': p.primaryForeground,
        'button.hoverBackground': alpha(p.primary, 0.9),
        'scrollbarSlider.background': alpha(p.mutedForeground, 0.3),
        'scrollbarSlider.hoverBackground': alpha(p.mutedForeground, 0.5),
        'scrollbarSlider.activeBackground': alpha(p.primary, 0.5),
        'diffEditor.border': '#00000000',
        'diffEditor.diagonalFill': alpha(p.mutedForeground, 0.3),
        'diffEditor.insertedLineBackground': alpha(p.diffAdded, dark ? 0.24 : 0.11),
        'diffEditor.removedLineBackground': alpha(p.diffRemoved, dark ? 0.24 : 0.11),
        'diffEditor.insertedTextBackground': alpha(p.diffAdded, dark ? 0.10 : 0.04),
        'diffEditor.removedTextBackground': alpha(p.diffRemoved, dark ? 0.10 : 0.04),
        'diffEditorGutter.insertedLineBackground': alpha(p.diffAdded, dark ? 0.32 : 0.16),
        'diffEditorGutter.removedLineBackground': alpha(p.diffRemoved, dark ? 0.32 : 0.16),
        'diffEditor.unchangedRegionBackground': p.card,
        'diffEditor.unchangedRegionForeground': p.mutedForeground,
        'diffEditor.unchangedRegionShadow': '#00000000'
      }
    })
    monaco.editor.setTheme(THEME_NAME)
  }
  update()
  let frame = 0
  const schedule = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      update()
    })
  }
  const observer = new MutationObserver(schedule)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style']
  })
  observer.observe(document.head, {
    subtree: true,
    childList: true,
    characterData: true
  })
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', schedule)
  const subscription = orca.on('theme', schedule)
  return () => {
    observer.disconnect()
    media.removeEventListener('change', schedule)
    if (frame) cancelAnimationFrame(frame)
    subscription.dispose()
  }
}

export function syncMonacoTheme(): () => void {
  try {
    return applyTheme()
  } catch (error) {
    console.warn('[git-diff] Monaco theme sync unavailable:', error)
    return () => {}
  }
}
