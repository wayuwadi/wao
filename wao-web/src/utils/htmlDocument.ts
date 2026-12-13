export function htmlDocument(source: string, interactive: boolean, hash: string) {
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src " +
    (interactive ? "'unsafe-inline'" : "'none'")
  // Set the fragment before page scripts run. Never interpolate raw input into a script.
  const anchor = interactive && hash
    ? `<script>location.hash=${JSON.stringify(hash).replace(/</g, '\\u003c')};document.addEventListener('DOMContentLoaded',()=>document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView())</script>`
    : ''
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">` +
    anchor + source.replace(/^\s*<!doctype html\s*>/i, '')
}
