// The Original frame: a document's own HTML and CSS (a designed mail) in a sandboxed srcdoc frame with no network
// (original.mjs explains the walls). With the kit's measuring script (original.mjs, Height) it takes the document's
// full height, so only the window scrolls; without it, a fixed height. Over a limit it draws nothing (ok: false):
// show the renderer.
import { originalDocument, frameScriptUrl, FRAME_SANDBOX, FRAME_SANDBOX_MEASURED, MAX_FRAME_HEIGHT } from './original.mjs'
import { env, h } from './dom.mjs'

const defaultParse = (html) => new DOMParser().parseFromString(html, 'text/html')

/**
 * Where the measuring script is: beside the kit's own cc-kit.js (kit/dist/cc-kit-frame.js), read while cc-kit.js
 * runs (document.currentScript is only set then). '' when the kit was not loaded as a script of its own.
 */
const KIT_SCRIPT = typeof document !== 'undefined' && document.currentScript && typeof document.currentScript.src === 'string' ? document.currentScript.src : ''
const defaultFrameScript = () => {
  if (!KIT_SCRIPT) return ''
  try {
    return new URL('cc-kit-frame.js', KIT_SCRIPT).href
  } catch {
    return ''
  }
}

/** The smallest height a report may set (px): a frame never collapses to nothing. */
const MIN_FRAME_HEIGHT = 24

export function mountOriginal(container, opts = {}) {
  const { doc } = env(opts)
  const parsed = (opts.parse || defaultParse)(typeof opts.html === 'string' ? opts.html : '')
  const assets = new Map()
  const given = opts.assets
  const assetOf = (id) => {
    if (assets.has(id)) return assets.get(id)
    if (typeof given === 'function') return given(id)
    return given && Object.prototype.hasOwnProperty.call(given, id) ? given[id] : null
  }
  // `frameScript`: the measuring script's URL (tests; a page that bundles the kit itself); default beside cc-kit.js.
  const script = frameScriptUrl(typeof opts.frameScript === 'string' ? opts.frameScript : defaultFrameScript())
  let built = originalDocument(parsed, { asset: assetOf, script })
  if (!built) return { el: null, ok: false, frame: null, links: [], setAsset() {}, destroy() {} }
  const frame = h(doc, 'iframe', {
    class: built.measured ? 'cc-kit-original-frame cc-kit-original-measured' : 'cc-kit-original-frame',
    // allow-scripts only when the document carries the measuring script (and its CSP allows only that file).
    sandbox: built.measured ? FRAME_SANDBOX_MEASURED : FRAME_SANDBOX,
    title: typeof opts.title === 'string' && opts.title ? opts.title : 'Original',
    referrerpolicy: 'no-referrer',
  })
  frame.setAttribute('srcdoc', built.html)
  const el = h(doc, 'div', { class: 'cc-kit-original' }, frame)
  container.appendChild(el)

  const view = doc.defaultView || null
  let pending = null
  let queued = false
  const apply = () => {
    queued = false
    if (pending === null) return
    frame.style.height = `${pending}px`
    pending = null
  }
  /**
   * A height from the frame: only from this frame's own window (another frame, the page itself or a window it
   * opened is ignored), only the exact type, only a finite number, clamped; one applied per animation frame.
   */
  const onMessage = (e) => {
    if (!e || !frame.contentWindow || e.source !== frame.contentWindow) return
    const m = e.data
    if (!m || typeof m !== 'object' || m.type !== 'cc-kit.frame-height') return
    const n = m.height
    if (typeof n !== 'number' || !Number.isFinite(n)) return
    pending = Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, Math.ceil(n)))
    if (queued) return
    queued = true
    if (view && typeof view.requestAnimationFrame === 'function') view.requestAnimationFrame(apply)
    else apply()
  }
  const listening = built.measured && view && typeof view.addEventListener === 'function'
  if (listening) view.addEventListener('message', onMessage)

  return {
    el,
    ok: true,
    frame,
    links: built.links,
    setAsset(id, dataUrl) {
      if (!built || !built.assets.has(id)) return
      assets.set(id, dataUrl)
      const next = originalDocument(parsed, { asset: assetOf, script })
      if (!next) return
      built = next
      frame.setAttribute('srcdoc', built.html)
    },
    destroy() {
      if (listening) view.removeEventListener('message', onMessage)
      if (el.parentNode) el.parentNode.removeChild(el)
    },
  }
}
