/*---------------------------------------------------------------------------------------------
 *  VSCode theme -> Orca token bridge.
 *
 *  Palette values are assembled from Microsoft VSCode 1.151.1 (MIT) sources:
 *    src/vs/platform/theme/common/colors/{baseColors,listColors,inputColors,menuColors,
 *      miscColors,editorColors}.ts (registry defaults)
 *    extensions/theme-defaults/themes/{2026-light,2026-dark}.json (default Light/Dark 2026,
 *      which include light_modern/dark_modern/light_plus/dark_plus/light_vs/dark_vs)
 *    extensions/git/package.json contributes.colors (gitDecoration.* fallbacks)
 *  See references/vscode-ui/SOURCE.md.
 *
 *  CSS variable names follow VSCode's asCssVariableName(): `--vscode-${id.replace(/\./g, '-')}`.
 *--------------------------------------------------------------------------------------------*/
(function (root) {
  'use strict'

  const UI = (root.UINext = root.UINext || {})

  const LIGHT = {
    '--vscode-foreground': '#202020',
    '--vscode-disabledForeground': '#BBBBBB',
    '--vscode-errorForeground': '#ad0707',
    '--vscode-descriptionForeground': '#606060',
    '--vscode-icon-foreground': '#606060',
    '--vscode-focusBorder': '#0069CC',
    '--vscode-contrastBorder': 'transparent',
    '--vscode-contrastActiveBorder': 'transparent',
    '--vscode-textLink-foreground': '#0069CC',
    '--vscode-textLink-activeForeground': '#0069CC',
    '--vscode-sideBar-background': '#FAFAFD',
    '--vscode-sideBar-foreground': '#202020',
    '--vscode-sideBar-border': '#F0F1F2',
    '--vscode-sideBarTitle-foreground': '#202020',
    '--vscode-sideBarSectionHeader-background': '#FAFAFD',
    '--vscode-sideBarSectionHeader-foreground': '#202020',
    '--vscode-sideBarSectionHeader-border': '#F0F1F2',
    '--vscode-editor-background': '#FFFFFF',
    '--vscode-editor-foreground': '#202020',
    '--vscode-editorWidget-background': '#FAFAFD',
    '--vscode-editorWidget-foreground': '#202020',
    '--vscode-editorWidget-border': '#E4E5E6',
    '--vscode-widget-border': '#E2E2E5',
    '--vscode-widget-shadow': '#00000000',
    '--vscode-panel-background': '#FAFAFD',
    '--vscode-panel-border': '#F0F1F2',
    '--vscode-button-foreground': '#FFFFFF',
    '--vscode-button-background': '#0069CC',
    '--vscode-button-hoverBackground': '#0063C1',
    '--vscode-button-border': '#0069CC',
    '--vscode-button-secondaryForeground': '#202020',
    '--vscode-button-secondaryBackground': '#EAEAEA',
    '--vscode-button-secondaryHoverBackground': '#F2F3F4',
    '--vscode-button-secondaryBorder': '#EAEAEA',
    '--vscode-button-separator': '#FFFFFF66',
    '--vscode-input-background': '#FFFFFF',
    '--vscode-input-foreground': '#202020',
    '--vscode-input-border': '#D8D8D866',
    '--vscode-input-placeholderForeground': '#999999',
    '--vscode-inputOption-activeBorder': '#F0F1F2',
    '--vscode-inputOption-activeForeground': '#202020',
    '--vscode-inputOption-activeBackground': '#D6D6D6',
    '--vscode-inputOption-hoverBackground': '#b8b8b850',
    '--vscode-inputValidation-infoBackground': '#E6F2FA',
    '--vscode-inputValidation-infoForeground': '#202020',
    '--vscode-inputValidation-infoBorder': '#0069CC',
    '--vscode-inputValidation-warningBackground': '#FDF6E3',
    '--vscode-inputValidation-warningForeground': '#202020',
    '--vscode-inputValidation-warningBorder': '#B69500',
    '--vscode-inputValidation-errorBackground': '#FDEDED',
    '--vscode-inputValidation-errorForeground': '#202020',
    '--vscode-inputValidation-errorBorder': '#ad0707',
    '--vscode-dropdown-background': '#FFFFFF',
    '--vscode-dropdown-foreground': '#202020',
    '--vscode-dropdown-border': '#D8D8D8',
    '--vscode-list-hoverBackground': '#00000014',
    '--vscode-list-hoverForeground': '#202020',
    '--vscode-list-activeSelectionBackground': '#00000025',
    '--vscode-list-activeSelectionForeground': '#202020',
    '--vscode-list-activeSelectionIconForeground': '#000000',
    '--vscode-list-inactiveSelectionBackground': '#DADADA99',
    '--vscode-list-inactiveSelectionForeground': '#202020',
    '--vscode-list-inactiveSelectionIconForeground': '#202020',
    '--vscode-list-focusBackground': '#00000025',
    '--vscode-list-focusForeground': '#202020',
    '--vscode-list-focusOutline': '#0069CC',
    '--vscode-list-focusAndSelectionOutline': '#005FB8',
    '--vscode-list-inactiveFocusBackground': 'transparent',
    '--vscode-list-inactiveFocusOutline': 'transparent',
    '--vscode-list-highlightForeground': '#0069CC',
    '--vscode-list-focusHighlightForeground': '#0069CC',
    '--vscode-list-dropBackground': '#0069CC15',
    '--vscode-list-filterMatchBackground': '#0069CC1A',
    '--vscode-list-filterMatchBorder': 'transparent',
    '--vscode-list-errorForeground': '#ad0707',
    '--vscode-list-warningForeground': '#667309',
    '--vscode-listFilterWidget-background': '#FAFAFD',
    '--vscode-listFilterWidget-outline': 'transparent',
    '--vscode-listFilterWidget-noMatchesOutline': '#BE1100',
    '--vscode-listFilterWidget-shadow': '#00000000',
    '--vscode-tree-indentGuidesStroke': '#a9a9a9',
    '--vscode-tree-inactiveIndentGuidesStroke': '#a9a9a966',
    '--vscode-tree-tableColumnsBorder': '#61616120',
    '--vscode-tree-tableOddRowsBackground': '#2020200a',
    '--vscode-menu-background': '#FAFAFD',
    '--vscode-menu-foreground': '#202020',
    '--vscode-menu-selectionBackground': '#0069CC1A',
    '--vscode-menu-selectionForeground': '#202020',
    '--vscode-menu-selectionBorder': '#0069CC',
    '--vscode-menu-separatorBackground': '#EEEEF1',
    '--vscode-menu-border': '#E4E5E6',
    '--vscode-badge-background': '#0069CC',
    '--vscode-badge-foreground': '#FFFFFF',
    '--vscode-progressBar-background': '#0069CC',
    '--vscode-toolbar-hoverBackground': '#0000001F',
    '--vscode-toolbar-activeBackground': '#D6D6D8',
    '--vscode-toolbar-hoverOutline': 'transparent',
    '--vscode-actionBar-toggledBackground': '#dddddd',
    '--vscode-scrollbar-shadow': '#00000000',
    '--vscode-scrollbarSlider-background': '#646464C0',
    '--vscode-scrollbarSlider-hoverBackground': '#646464D0',
    '--vscode-scrollbarSlider-activeBackground': '#646464E0',
    '--vscode-keybindingLabel-background': '#dddddd66',
    '--vscode-keybindingLabel-foreground': '#3B3B3B',
    '--vscode-keybindingLabel-border': '#cccccc66',
    '--vscode-keybindingLabel-bottomBorder': '#bbbbbb66',
    '--vscode-checkbox-background': '#EAEAEA',
    '--vscode-checkbox-foreground': '#606060',
    '--vscode-checkbox-border': '#868686',
    '--vscode-checkbox-disabled-background': '#c3c3c3',
    '--vscode-checkbox-disabled-foreground': '#878787',
    '--vscode-editor-findMatchHighlightBackground': '#0069CC1A',
    '--vscode-editor-findMatchBackground': '#0069CC40',
    '--vscode-editor-findMatchHighlightBorder': 'transparent',
    '--vscode-gitDecoration-addedResourceForeground': '#587c0c',
    '--vscode-gitDecoration-modifiedResourceForeground': '#667309',
    '--vscode-gitDecoration-deletedResourceForeground': '#ad0707',
    '--vscode-gitDecoration-renamedResourceForeground': '#007100',
    '--vscode-gitDecoration-untrackedResourceForeground': '#587c0c',
    '--vscode-gitDecoration-ignoredResourceForeground': '#8E8E90',
    '--vscode-gitDecoration-stageModifiedResourceForeground': '#667309',
    '--vscode-gitDecoration-stageDeletedResourceForeground': '#ad0707',
    '--vscode-gitDecoration-conflictingResourceForeground': '#ad0707',
    '--vscode-gitDecoration-submoduleResourceForeground': '#1258a7'
  }

  const DARK = {
    '--vscode-foreground': '#bfbfbf',
    '--vscode-disabledForeground': '#555555',
    '--vscode-errorForeground': '#f48771',
    '--vscode-descriptionForeground': '#8C8C8C',
    '--vscode-icon-foreground': '#8C8C8C',
    '--vscode-focusBorder': '#3994BCB3',
    '--vscode-contrastBorder': 'transparent',
    '--vscode-contrastActiveBorder': 'transparent',
    '--vscode-textLink-foreground': '#48A0C7',
    '--vscode-textLink-activeForeground': '#53A5CA',
    '--vscode-sideBar-background': '#191A1B',
    '--vscode-sideBar-foreground': '#bfbfbf',
    '--vscode-sideBar-border': '#2A2B2C',
    '--vscode-sideBarTitle-foreground': '#bfbfbf',
    '--vscode-sideBarSectionHeader-background': '#191A1B',
    '--vscode-sideBarSectionHeader-foreground': '#bfbfbf',
    '--vscode-sideBarSectionHeader-border': '#2A2B2C',
    '--vscode-editor-background': '#121314',
    '--vscode-editor-foreground': '#BBBEBF',
    '--vscode-editorWidget-background': '#202122',
    '--vscode-editorWidget-foreground': '#bfbfbf',
    '--vscode-editorWidget-border': '#2A2B2C',
    '--vscode-widget-border': '#2A2B2C',
    '--vscode-widget-shadow': '#0000005C',
    '--vscode-panel-background': '#191A1B',
    '--vscode-panel-border': '#2A2B2C',
    '--vscode-button-foreground': '#FFFFFF',
    '--vscode-button-background': '#297AA0',
    '--vscode-button-hoverBackground': '#2B7DA3',
    '--vscode-button-border': '#297AA0',
    '--vscode-button-secondaryForeground': '#CCCCCC',
    '--vscode-button-secondaryBackground': '#00000000',
    '--vscode-button-secondaryHoverBackground': '#FFFFFF10',
    '--vscode-button-secondaryBorder': '#333536',
    '--vscode-button-separator': '#FFFFFF66',
    '--vscode-input-background': '#191A1B',
    '--vscode-input-foreground': '#bfbfbf',
    '--vscode-input-border': '#333536',
    '--vscode-input-placeholderForeground': '#555555',
    '--vscode-inputOption-activeBorder': '#2A2B2C',
    '--vscode-inputOption-activeForeground': '#bfbfbf',
    '--vscode-inputOption-activeBackground': '#313233',
    '--vscode-inputOption-hoverBackground': '#5a5d5e80',
    '--vscode-inputValidation-infoBackground': '#1E3A47',
    '--vscode-inputValidation-infoForeground': '#bfbfbf',
    '--vscode-inputValidation-infoBorder': '#3994BC',
    '--vscode-inputValidation-warningBackground': '#352A05',
    '--vscode-inputValidation-warningForeground': '#bfbfbf',
    '--vscode-inputValidation-warningBorder': '#B89500',
    '--vscode-inputValidation-errorBackground': '#3A1D1D',
    '--vscode-inputValidation-errorForeground': '#bfbfbf',
    '--vscode-inputValidation-errorBorder': '#BE1100',
    '--vscode-dropdown-background': '#191A1B',
    '--vscode-dropdown-foreground': '#bfbfbf',
    '--vscode-dropdown-border': '#333536',
    '--vscode-list-hoverBackground': '#FFFFFF14',
    '--vscode-list-hoverForeground': '#bfbfbf',
    '--vscode-list-activeSelectionBackground': '#FFFFFF22',
    '--vscode-list-activeSelectionForeground': '#ededed',
    '--vscode-list-activeSelectionIconForeground': '#FFF',
    '--vscode-list-inactiveSelectionBackground': '#2C2D2E',
    '--vscode-list-inactiveSelectionForeground': '#ededed',
    '--vscode-list-inactiveSelectionIconForeground': '#ededed',
    '--vscode-list-focusBackground': '#FFFFFF22',
    '--vscode-list-focusForeground': '#bfbfbf',
    '--vscode-list-focusOutline': '#3994BCB3',
    '--vscode-list-focusAndSelectionOutline': '#3994BCB3',
    '--vscode-list-inactiveFocusBackground': 'transparent',
    '--vscode-list-inactiveFocusOutline': 'transparent',
    '--vscode-list-highlightForeground': '#48A0C7',
    '--vscode-list-focusHighlightForeground': '#48A0C7',
    '--vscode-list-dropBackground': '#3994BC1A',
    '--vscode-list-filterMatchBackground': '#27678280',
    '--vscode-list-filterMatchBorder': 'transparent',
    '--vscode-list-errorForeground': '#f48771',
    '--vscode-list-warningForeground': '#e5ba7d',
    '--vscode-listFilterWidget-background': '#202122',
    '--vscode-listFilterWidget-outline': 'transparent',
    '--vscode-listFilterWidget-noMatchesOutline': '#BE1100',
    '--vscode-listFilterWidget-shadow': '#0000005C',
    '--vscode-tree-indentGuidesStroke': '#585858',
    '--vscode-tree-inactiveIndentGuidesStroke': '#58585866',
    '--vscode-tree-tableColumnsBorder': '#CCCCCC20',
    '--vscode-tree-tableOddRowsBackground': '#bfbfbf0a',
    '--vscode-menu-background': '#202122',
    '--vscode-menu-foreground': '#bfbfbf',
    '--vscode-menu-selectionBackground': '#3994BC26',
    '--vscode-menu-selectionForeground': '#bfbfbf',
    '--vscode-menu-selectionBorder': '#3994BC',
    '--vscode-menu-separatorBackground': '#2A2B2C',
    '--vscode-menu-border': '#2A2B2C',
    '--vscode-badge-background': '#307E9F',
    '--vscode-badge-foreground': '#FFFFFF',
    '--vscode-progressBar-background': '#878889',
    '--vscode-toolbar-hoverBackground': '#5a5d5e50',
    '--vscode-toolbar-activeBackground': '#FFFFFF33',
    '--vscode-toolbar-hoverOutline': 'transparent',
    '--vscode-actionBar-toggledBackground': '#383a49',
    '--vscode-scrollbar-shadow': '#191B1D4D',
    '--vscode-scrollbarSlider-background': '#A8A9AA85',
    '--vscode-scrollbarSlider-hoverBackground': '#A8A9AA90',
    '--vscode-scrollbarSlider-activeBackground': '#A8A9AA9C',
    '--vscode-keybindingLabel-background': '#8080802b',
    '--vscode-keybindingLabel-foreground': '#CCCCCC',
    '--vscode-keybindingLabel-border': '#33333399',
    '--vscode-keybindingLabel-bottomBorder': '#44444499',
    '--vscode-checkbox-background': '#242526',
    '--vscode-checkbox-foreground': '#8C8C8C',
    '--vscode-checkbox-border': '#707070',
    '--vscode-checkbox-disabled-background': '#454647',
    '--vscode-checkbox-disabled-foreground': '#6b6c6d',
    '--vscode-editor-findMatchHighlightBackground': '#27678280',
    '--vscode-editor-findMatchBackground': '#27678290',
    '--vscode-editor-findMatchHighlightBorder': 'transparent',
    '--vscode-gitDecoration-addedResourceForeground': '#73c991',
    '--vscode-gitDecoration-modifiedResourceForeground': '#e5ba7d',
    '--vscode-gitDecoration-deletedResourceForeground': '#f48771',
    '--vscode-gitDecoration-renamedResourceForeground': '#73C991',
    '--vscode-gitDecoration-untrackedResourceForeground': '#73c991',
    '--vscode-gitDecoration-ignoredResourceForeground': '#8C8C8C',
    '--vscode-gitDecoration-stageModifiedResourceForeground': '#e5ba7d',
    '--vscode-gitDecoration-stageDeletedResourceForeground': '#f48771',
    '--vscode-gitDecoration-conflictingResourceForeground': '#f48771',
    '--vscode-gitDecoration-submoduleResourceForeground': '#8db9e2'
  }

  // Orca plugin-frame tokens mapped onto VSCode CSS variables. Each entry keeps the
  // light/dark VSCode palette value as the fallback inside var().
  const ORCA_TOKEN_MAP = {
    '--vscode-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-sideBar-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-sideBarSectionHeader-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-sideBarTitle-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-editor-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-editorWidget-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-descriptionForeground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-disabledForeground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-icon-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-errorForeground': 'var(--orca-destructive, {fallback})',
    '--vscode-focusBorder': 'var(--orca-ring, var(--orca-primary, {fallback}))',
    '--vscode-list-focusOutline': 'var(--orca-ring, var(--orca-primary, {fallback}))',
    '--vscode-textLink-foreground': 'var(--orca-primary, {fallback})',
    '--vscode-textLink-activeForeground': 'var(--orca-primary, {fallback})',
    '--vscode-sideBar-background': 'var(--orca-background, {fallback})',
    '--vscode-sideBar-border': 'var(--orca-border, {fallback})',
    '--vscode-sideBarSectionHeader-background': 'var(--orca-background, {fallback})',
    '--vscode-sideBarSectionHeader-border': 'var(--orca-border, {fallback})',
    '--vscode-editor-background': 'var(--orca-background, {fallback})',
    '--vscode-editorWidget-background': 'var(--orca-popover, var(--orca-card, {fallback}))',
    '--vscode-editorWidget-border': 'var(--orca-border, {fallback})',
    '--vscode-widget-border': 'var(--orca-border, {fallback})',
    '--vscode-panel-background': 'var(--orca-background, {fallback})',
    '--vscode-panel-border': 'var(--orca-border, {fallback})',
    '--vscode-menu-background': 'var(--orca-popover, var(--orca-card, {fallback}))',
    '--vscode-menu-foreground': 'var(--orca-popover-foreground, var(--orca-foreground, {fallback}))',
    '--vscode-menu-border': 'var(--orca-border, {fallback})',
    '--vscode-menu-separatorBackground': 'var(--orca-border, {fallback})',
    '--vscode-menu-selectionForeground': 'var(--orca-foreground, {fallback})',
    '--vscode-menu-selectionBorder': 'var(--orca-ring, {fallback})',
    '--vscode-button-foreground': 'var(--orca-primary-foreground, {fallback})',
    '--vscode-button-background': 'var(--orca-primary, {fallback})',
    '--vscode-button-hoverBackground': 'color-mix(in srgb, var(--orca-primary, {fallback}) 88%, black)',
    '--vscode-button-border': 'var(--orca-primary, {fallback})',
    '--vscode-button-secondaryForeground': 'var(--orca-secondary-foreground, var(--orca-foreground, {fallback}))',
    '--vscode-button-secondaryBackground': 'var(--orca-secondary, var(--orca-muted, {fallback}))',
    '--vscode-button-secondaryHoverBackground': 'var(--orca-accent, {fallback})',
    '--vscode-button-secondaryBorder': 'var(--orca-border, {fallback})',
    '--vscode-input-background': 'var(--orca-background, {fallback})',
    '--vscode-input-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-input-border': 'var(--orca-input, var(--orca-border, {fallback}))',
    '--vscode-input-placeholderForeground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-dropdown-background': 'var(--orca-popover, var(--orca-card, {fallback}))',
    '--vscode-dropdown-foreground': 'var(--orca-popover-foreground, var(--orca-foreground, {fallback}))',
    '--vscode-dropdown-border': 'var(--orca-border, {fallback})',
    '--vscode-list-hoverBackground': 'var(--orca-accent, {fallback})',
    '--vscode-list-hoverForeground': 'var(--orca-foreground, {fallback})',
    '--vscode-list-activeSelectionBackground': 'var(--orca-accent, {fallback})',
    '--vscode-list-activeSelectionForeground': 'var(--orca-accent-foreground, var(--orca-foreground, {fallback}))',
    '--vscode-list-activeSelectionIconForeground': 'var(--orca-accent-foreground, var(--orca-foreground, {fallback}))',
    '--vscode-list-inactiveSelectionBackground': 'var(--orca-accent, {fallback})',
    '--vscode-list-inactiveSelectionForeground': 'var(--orca-foreground, {fallback})',
    '--vscode-list-inactiveSelectionIconForeground': 'var(--orca-foreground, {fallback})',
    '--vscode-list-focusBackground': 'var(--orca-accent, {fallback})',
    '--vscode-list-focusForeground': 'var(--orca-foreground, {fallback})',
    '--vscode-list-focusAndSelectionOutline': 'var(--orca-ring, {fallback})',
    '--vscode-badge-background': 'var(--orca-muted, {fallback})',
    '--vscode-badge-foreground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-progressBar-background': 'var(--orca-primary, {fallback})',
    '--vscode-toolbar-hoverBackground': 'var(--orca-accent, {fallback})',
    '--vscode-toolbar-activeBackground': 'var(--orca-accent, {fallback})',
    '--vscode-actionBar-toggledBackground': 'var(--orca-accent, {fallback})',
    '--vscode-checkbox-background': 'var(--orca-background, {fallback})',
    '--vscode-checkbox-border': 'var(--orca-border, {fallback})',
    '--vscode-checkbox-foreground': 'var(--orca-foreground, {fallback})',
    '--vscode-checkbox-disabled-background': 'var(--orca-muted, {fallback})',
    '--vscode-checkbox-disabled-foreground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-inputOption-activeBackground': 'var(--orca-accent, {fallback})',
    '--vscode-inputOption-activeForeground': 'var(--orca-foreground, {fallback})',
    '--vscode-inputOption-activeBorder': 'var(--orca-ring, {fallback})',
    '--vscode-scrollbarSlider-background': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-scrollbarSlider-hoverBackground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-scrollbarSlider-activeBackground': 'var(--orca-muted-foreground, {fallback})',
    '--vscode-keybindingLabel-foreground': 'var(--orca-muted-foreground, {fallback})'
  }

  // Orca theme fallback palette (matches src/editor/theme.ts FALLBACK_LIGHT/DARK) used by
  // the demo to simulate host --orca-* variables when previewed outside Orca.
  const ORCA_SIM_TOKENS = {
    light: {
      '--orca-background': '#ffffff',
      '--orca-foreground': '#171717',
      '--orca-card': '#ffffff',
      '--orca-card-foreground': '#171717',
      '--orca-popover': '#ffffff',
      '--orca-popover-foreground': '#171717',
      '--orca-muted': '#f5f5f5',
      '--orca-muted-foreground': '#737373',
      '--orca-border': '#e5e5e5',
      '--orca-accent': '#f5f5f5',
      '--orca-primary': '#171717',
      '--orca-primary-foreground': '#ffffff',
      '--orca-secondary': '#f5f5f5',
      '--orca-secondary-foreground': '#171717',
      '--orca-destructive': '#c85858',
      '--orca-ring': '#171717',
      '--orca-input': '#e5e5e5'
    },
    dark: {
      '--orca-background': '#171717',
      '--orca-foreground': '#fafafa',
      '--orca-card': '#171717',
      '--orca-card-foreground': '#fafafa',
      '--orca-popover': '#171717',
      '--orca-popover-foreground': '#fafafa',
      '--orca-muted': '#262626',
      '--orca-muted-foreground': '#a3a3a3',
      '--orca-border': '#333333',
      '--orca-accent': '#262626',
      '--orca-primary': '#fafafa',
      '--orca-primary-foreground': '#171717',
      '--orca-secondary': '#262626',
      '--orca-secondary-foreground': '#fafafa',
      '--orca-destructive': '#c85858',
      '--orca-ring': '#d4d4d4',
      '--orca-input': '#333333'
    }
  }

  const MODES = ['light', 'dark', 'orca-light', 'orca-dark']

  function parseMode(mode) {
    const normalized = String(mode || 'light').toLowerCase()
    if (normalized === 'orca-light' || normalized === 'orca-dark') {
      return { mode: normalized, source: 'orca', scheme: normalized.endsWith('dark') ? 'dark' : 'light' }
    }
    const scheme = normalized === 'dark' || normalized === 'dark-modern' || normalized === 'vs-dark' ? 'dark' : 'light'
    return { mode: scheme, source: 'vscode', scheme }
  }

  function palette(scheme) {
    return scheme === 'dark' ? DARK : LIGHT
  }

  function resolveTokens(mode) {
    const parsed = parseMode(mode)
    const base = palette(parsed.scheme)
    const tokens = {}
    for (const token of Object.keys(base)) {
      if (parsed.source === 'orca' && ORCA_TOKEN_MAP[token]) {
        tokens[token] = ORCA_TOKEN_MAP[token].replace('{fallback}', base[token])
      } else {
        tokens[token] = base[token]
      }
    }
    return { ...parsed, tokens }
  }

  function applyOrcaSimTokens(scheme, target) {
    const el = target || root.document.documentElement
    const sim = ORCA_SIM_TOKENS[scheme === 'dark' ? 'dark' : 'light']
    for (const [token, value] of Object.entries(sim)) el.style.setProperty(token, value)
    return sim
  }

  function clearOrcaSimTokens(target) {
    const el = target || root.document.documentElement
    const sim = ORCA_SIM_TOKENS.light
    for (const token of Object.keys(sim)) el.style.removeProperty(token)
  }

  // Applies the chosen theme mode to a root element (document.documentElement by default).
  // Also toggles vs/vs-dark on the workbench element and sets data attributes for CSS hooks.
  function applyTheme(mode, options) {
    const opts = options || {}
    const doc = opts.document || root.document
    const rootEl = opts.root || (doc && doc.documentElement)
    if (!rootEl) throw new Error('applyTheme requires a document or root element')
    const workbench = opts.workbench || rootEl.querySelector('.monaco-workbench')
    const resolved = resolveTokens(mode)
    if (rootEl.style) {
      for (const [token, value] of Object.entries(resolved.tokens)) rootEl.style.setProperty(token, value)
    }
    if (workbench) {
      workbench.classList.toggle('vs', resolved.scheme === 'light')
      workbench.classList.toggle('vs-dark', resolved.scheme === 'dark')
      workbench.setAttribute('data-theme-mode', resolved.mode)
      workbench.setAttribute('data-theme-scheme', resolved.scheme)
      workbench.setAttribute('data-theme-source', resolved.source)
    }
    if (rootEl.setAttribute) {
      rootEl.setAttribute('data-ui-theme', resolved.mode)
      rootEl.setAttribute('data-ui-scheme', resolved.scheme)
    }
    if (resolved.source === 'orca') {
      if (opts.simulateOrca !== false) applyOrcaSimTokens(resolved.scheme, rootEl)
    } else if (opts.clearOrcaSim !== false) {
      clearOrcaSimTokens(rootEl)
    }
    return resolved
  }

  function cssVariable(token) {
    const name = String(token).startsWith('--') ? token : '--vscode-' + String(token).replace(/\./g, '-')
    return 'var(' + name + ')'
  }

  UI.theme = {
    LIGHT,
    DARK,
    ORCA_TOKEN_MAP,
    ORCA_SIM_TOKENS,
    MODES,
    parseMode,
    palette,
    resolveTokens,
    applyTheme,
    applyOrcaSimTokens,
    clearOrcaSimTokens,
    cssVariable
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
