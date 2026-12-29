// Browser entry for the P3 graph-next custom editor.
// Replaces mhutchie v1.4.6's acquireVsCodeApi boot with our Orca adapter
// (window.orca) while keeping the ported web frontend as the app base.

import { createOrcaAdapter, errorMessage, type OrcaFrameLike } from './adapter'
import { GraphNextApp } from './app'

export async function boot(win: Window = window): Promise<GraphNextApp | null> {
  const doc = win.document
  const frame = (win as unknown as { orca?: OrcaFrameLike }).orca
  if (!frame) {
    const root = doc.getElementById('fatalRoot')
    if (root) {
      root.className = 'fatal-error'
      root.textContent =
        'Git Graph error: Orca frame API (window.orca) is unavailable. Open this editor from the git-graph plugin in Orca.'
    }
    return null
  }
  const adapter = createOrcaAdapter(frame, win)
  const app = new GraphNextApp(win, adapter)
  try {
    await app.mount()
    return app
  } catch (error) {
    try {
      const root = doc.getElementById('fatalRoot')
      if (root) {
        root.className = 'fatal-error'
        root.textContent = 'Git Graph error: ' + errorMessage(error)
      }
      console.error(error)
    } catch {
      /* nothing else to do */
    }
    return null
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  void boot(window)
}
