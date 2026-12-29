# Third-party notices for `src/ui-next/`

This folder ports UI primitives from **Microsoft VSCode 1.151.1** and bundles the
**codicon** font from **@vscode/codicons 0.0.46-54**. Upstream source paths, commit and
SHA-256 manifest are in [`references/vscode-ui/SOURCE.md`](../../references/vscode-ui/SOURCE.md).

## VSCode source (MIT)

Files in `src/ui-next/` adapted from VSCode (`icons.js`, `theme.js`, `primitives.js`,
`scm.js`, `ui-next.css`, `codicons.css` derived rules, `codicon.ttf` usage) retain their
upstream attribution headers.

```
MIT License

Copyright (c) 2015 - present Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Codicons (`codicon.ttf`, `codicons.css` base glyphs)

- Package: `@vscode/codicons@0.0.46-54` (https://registry.npmjs.org/@vscode/codicons/-/codicons-0.0.46-54.tgz)
- Icons: **CC-BY-4.0** — Copyright (c) Microsoft Corporation.
  Full license text: `references/vscode-ui/codicon-package-LICENSE.txt`.
- Code: **MIT** — Copyright (c) Microsoft Corporation.
  Full license text: `references/vscode-ui/codicon-package-LICENSE-CODE.txt`.
- The base glyph CSS in `codicons.css` is the package `dist/codicon.css`; `.codicon`
  base/modifier rules are VSCode's `codicon.css` + `codicon-modifiers.css`; derived icon
  aliases (`menu-selection`, `menu-submenu`, `drop-down-button`, ...) come from VSCode's
  `src/vs/base/common/codicons.ts`.

When distributing plugin UI that includes `src/ui-next/`, keep the VSCode copyright
headers, this notice, and the two codicon license files. P2 integrated this folder into
the live Source Control panel (`src/panel.html`, `src/panel.css`, `src/panel.js`,
`src/ui-next/panel-app.js`, `src/ui-next/panel-runtime.js`, with legacy fallback in
`src/panel-legacy.*`); root `NOTICE` section 4 and `licenses/vscode.txt`,
`licenses/codicons-icons-CC-BY-4.0.txt`, `licenses/codicons-MIT.txt` include these
attributions for distribution.
