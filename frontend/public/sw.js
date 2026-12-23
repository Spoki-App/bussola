const DEFAULT_PORT = '8765'

const OFFLINE_PAGE = String.raw`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <title>bussola is not running</title>
    <style>
      :root { color-scheme: light dark; --text: #16213a; --muted: #5b6478; --background: #ffffff; --surface: #f4f6fa; --accent: #2952cc; }
      @media (prefers-color-scheme: dark) {
        :root { --text: #e4e9f2; --muted: #9aa5bc; --background: #0e1424; --surface: #141c2e; --accent: #8aabff; }
      }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--background); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
      main { max-width: 32rem; padding: 2rem; }
      h1 { font-size: 1.4rem; margin: 0 0 0.75rem; }
      p { margin: 0.75rem 0; }
      code { background: var(--surface); border-radius: 4px; padding: 0.1rem 0.35rem; }
      a { color: var(--accent); }
      .start { display: inline-block; margin: 0.5rem 0 0.25rem; padding: 0.65rem 1.5rem; border-radius: 6px; background: var(--accent); color: var(--background); font-size: 1.05rem; font-weight: 600; text-decoration: none; }
      .start:hover { filter: brightness(1.12); }
      .start:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
      .muted { color: var(--muted); }
    </style>
  </head>
  <body>
    <main>
      <h1>bussola is not running</h1>
      <div id="start">
        <a id="start-link" class="start" href="bussola://">Start bussola</a>
        <p>If it doesn't work, run <code>bussola install-handler</code> once in a terminal, then press the button again.</p>
      </div>
      <p>If you opened bussola from a pull request link, a <code>bussola://</code> link or a <code>https://bussola.spoki.com/</code> link, open that link again: it starts bussola. No terminal is needed.</p>
      <p>Otherwise start it in a terminal with <code id="command">bussola serve</code>.</p>
      <p class="muted">This page reloads by itself once bussola is running.</p>
    </main>
    <script>
      const PULL_REQUEST_PATH = /^\/github\.com\/([\w.-]{1,100}\/[\w.-]{1,100})\/pull\/([1-9]\d{0,8})(?:\/.*)?$/
      const REVIEW_PATH = /^\/reviews\/([1-9]\d{0,8})\/?$/
      const PAGE_ANCHOR = /^#[\w-]{1,100}$/
      const THREAD_ID = /^[0-9a-f]{32}$/
      const isFilePath = (value) => value.length <= 1024 && !/[\\\x00-\x1f\x7f]/.test(value) && value.split('/').every((segment) => !['', '.', '..'].includes(segment))
      const FOCUS = {
        path: isFilePath,
        line: (value, link) => /^[1-9]\d{0,8}$/.test(value) && link.has('path'),
        thread: (value) => THREAD_ID.test(value),
        comment: (value) => /^[1-9]\d{0,19}$/.test(value),
      }
      const REVIEW_FOCUS = { ...FOCUS, code: (value) => THREAD_ID.test(value) }
      const withFocus = (link, search, focus) => {
        const query = new URLSearchParams(search)
        for (const [name, valid] of Object.entries(focus)) {
          const value = query.get(name)
          if (value !== null && valid(value, link)) {
            link.set(name, value)
          }
        }
        return link.toString().replaceAll('%2F', '/')
      }
      const startLink = (pathname, search, hash) => {
        const review = REVIEW_PATH.exec(pathname)
        if (review) {
          const query = withFocus(new URLSearchParams(), search, REVIEW_FOCUS)
          return 'bussola://reviews/' + review[1] + (query ? '?' + query : '') + (PAGE_ANCHOR.test(hash) ? hash : '')
        }
        const pullRequest = PULL_REQUEST_PATH.exec(pathname)
        if (!pullRequest) {
          return 'bussola://'
        }
        return 'bussola://review?' + withFocus(new URLSearchParams({ repo: pullRequest[1], pr: pullRequest[2] }), search, FOCUS)
      }
      if (location.port && location.port !== '${DEFAULT_PORT}') {
        document.getElementById('command').textContent = 'bussola serve --port ' + location.port
        document.getElementById('start').remove()
      } else {
        document.getElementById('start-link').href = startLink(location.pathname, location.search, location.hash)
      }
      const isBussola = (body) => body.app === 'bussola' || body.code === 'invalid_token'
      setInterval(() => fetch('/api/health', { cache: 'no-store' }).then((response) => response.json()).then((body) => isBussola(body) && location.reload(), () => undefined), 2000)
    </script>
  </body>
</html>`

self.addEventListener('install', (event) => {
  event.addRoutes?.({ condition: { not: { requestMode: 'navigate' } }, source: 'network' })?.catch(() => undefined)
  self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE_PAGE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })))
  }
})
