// Compare Vite's content-hashed entry, including after rollbacks. Only fetch HTML.
export function watchDeployments() {
  const selector = 'script[type="module"][src]'
  const entry = document.querySelector<HTMLScriptElement>(selector)?.src
  if (!entry) return
  const url = new URL(location.href)
  const previous = url.searchParams.get('_aether_update')
  if (previous) {
    url.searchParams.delete('_aether_update')
    history.replaceState(history.state, '', url)
  }
  let pending = false
  let lastCheck = 0
  let lastInteraction = 0
  let reloading = false
  let banner: HTMLButtonElement | undefined
  let edited = false
  let editingAuth = false
  document.addEventListener('input', event => {
    if (event.target instanceof Element) {
      if (event.target.closest('.auth-card')) editingAuth = true
      else edited = true
    }
  }, true)
  // A user may be several steps into a wizard with no inputs currently mounted.
  for (const name of ['pointerdown', 'keydown']) {
    window.addEventListener(name, () => { lastInteraction = Date.now() }, { capture: true })
  }

  async function check(force = false) {
    if (pending || reloading || document.hidden || !navigator.onLine ||
        (!force && Date.now() - lastCheck < 15000)) return
    pending = true
    lastCheck = Date.now()
    try {
      const res = await fetch('/?__release=' + Date.now(), {
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok || res.redirected) return
      const page = new DOMParser().parseFromString(await res.text(), 'text/html')
      const src = page.querySelector(selector)?.getAttribute('src')
      if (!src || !/^\/assets\/index-[\w-]+\.js$/.test(src)) return
      if (new URL(src, location.origin).href === entry) {
        banner?.remove()
        banner = undefined
        return
      }
      const reload = () => {
        const next = new URL(location.href)
        next.searchParams.set('_aether_update', Date.now().toString())
        reloading = true
        location.replace(next.href)
      }
      if (!document.querySelector('.auth-shell')) editingAuth = false
      const busy = Date.now() - lastInteraction < 30000 || edited || editingAuth || document.hidden ||
        document.querySelector('dialog[open], [role="dialog"], input[autocomplete="one-time-code"], [aria-busy="true"], .animate-spin') ||
        Array.from(document.querySelectorAll('input, textarea')).some(el =>
          (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['hidden','checkbox','radio'].includes(el.type))) && el.value) ||
        /auth|invite|share|callback/i.test(location.hash + location.pathname + location.search)
      // A stale CDN response must never cause a reload loop.
      if (!busy && !(previous && Date.now() - Number(previous) < 120000)) {
        reload()
      } else if (!banner) {
        banner = document.createElement('button')
        banner.type = 'button'
        banner.textContent = 'Update available · Reload'
        banner.className = 'deployment-update'
        banner.addEventListener('click', () => {
          if (confirm('Reload Aether now? Unsaved changes will be lost.')) reload()
        })
        document.body.append(banner)
      }
    } catch { /* A failed update check must leave the current app running. */ }
    finally { pending = false }
  }
  window.addEventListener('pageshow', () => void check())
  window.addEventListener('focus', () => void check())
  window.addEventListener('online', () => void check(true))
  document.addEventListener('visibilitychange', () => void check())
  window.addEventListener('vite:preloadError', () => void check(true))
  window.setInterval(() => void check(), 60000)
  void check()
}
