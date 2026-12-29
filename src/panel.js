/*
 * Source Control panel bootstrap.
 *
 * Default UI: VSCode 1.151.1-derived panel built on src/ui-next/ primitives
 * (panel-app.js / panel-runtime.js / panel.css / codicons / theme bridge).
 *
 * Legacy fallback: saved as panel-legacy.html/css/js and selected with
 * ?ui=legacy or plugin storage sourceControl.ui === 'legacy'.
 */
(() => {
  function redirectToLegacy() {
    try {
      const target = new URL('./panel-legacy.html' + (window.location.search || ''), window.location.href)
      window.location.replace(target.href)
    } catch {
      try {
        window.location.href = './panel-legacy.html'
      } catch {
        /* best effort */
      }
    }
  }

  let params = null
  try {
    params = new URLSearchParams(window.location.search || '')
  } catch {
    params = new URLSearchParams('')
  }
  if (params.get('ui') === 'legacy') {
    redirectToLegacy()
    return
  }

  const app = window.UINext && window.UINext.panelApp
  if (!app || typeof app.init !== 'function') {
    console.error('[source-control] ui-next panel scripts failed to load')
    return
  }

  let pref = Promise.resolve(null)
  try {
    if (window.orca && window.orca.storage && typeof window.orca.storage.get === 'function') {
      pref = Promise.resolve(window.orca.storage.get('sourceControl.ui'))
    }
  } catch {
    pref = Promise.resolve(null)
  }

  pref
    .then((value) => {
      if (value === 'legacy') {
        redirectToLegacy()
        return null
      }
      return app.init()
    })
    .catch((error) => {
      console.error('[source-control] failed to initialise panel', error)
    })
})()
