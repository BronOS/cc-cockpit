// Kit copy of plugins/reviewer/src/page/original.mjs (copied, not moved: the original stays where it is). Change both
// together, except Height below (the kit's measured frame, which the reviewer does not have) and the paper's margin
// (none for a designed mail, body.cc-kit-bare for a bare one).
// annotate's `originals` (feature 'original', app 0.13.0): a document's own HTML and CSS (a designed
// mail: a Jira notification's issue card, its old values struck through in red and the new ones in
// green, layout tables), shown as the sender made it inside a frame that can run none of the mail's
// script (the kit's measured frame runs only the kit's own height script, see Height) nor reach the
// network, beside the allow-list rendering of sanitize.mjs (the Reader view).
//
// The frame is the wall, and it must hold even when the caller's sanitizer (the Gmail plugin's
// original mode, the second wall) and this walk (a third) miss something:
//
// - `<iframe sandbox="allow-popups">` (FRAME_SANDBOX): every other sandbox flag on. No script (no
//   allow-scripts: inline script, event handlers and javascript: URLs are blocked by the browser, and
//   a meta refresh too: "Refused to execute the redirect ... the document is sandboxed"; the kit's measured
//   frame has allow-scripts, so there only the walk's dropping of <meta> stops a refresh, see Height), an opaque
//   origin (no allow-same-origin: nothing in it can reach this page, its storage or its port to the
//   host), no form submission (allow-forms), no top navigation (allow-top-navigation), and popups
//   that stay sandboxed (no allow-popups-to-escape-sandbox; moot, as main denies every window). The
//   popup is the one signal of a link click, see Links below. The reviewer page is itself sandboxed
//   (`allow-scripts allow-popups` as an overlay, core's PluginFrame / HtmlOverlay, and the same in
//   its CSP header) and sandbox flags only add up down the tree, so the frame can have no more.
// - A CSP from two places, both enforced. The frame is a `srcdoc` document, and Chromium gives a
//   srcdoc document its parent's policy container: the reviewer page's header CSP (core's pluginCsp:
//   `default-src 'none'`, img-src only this plugin's files and data:, no frames, no connect) applies
//   inside it as is. The document also starts with ORIGINAL_CSP as a meta tag, the first child of
//   its head (written here, before any of the caller's markup, so nothing of the mail comes before
//   it): images from data: only (an asset reaches the frame as its data: URL), inline styles only,
//   nothing else at all, no form action, no base URL. Verified in Electron 45 (Chromium 156): an http
//   image, a CSS url() background, `@import`, `<link rel=stylesheet>` and `<base href>` in a srcdoc
//   frame each print two violations, one per policy.
// - Why srcdoc and not a document served by a custom protocol with the CSP as a header: the header
//   would be the only policy (a protocol response does not inherit the parent's), main would have to
//   hold the mail and map a URL to it, and the reviewer page's `frame-src 'none'` would have to open
//   for that URL. A srcdoc frame is not a fetch: `frame-src 'none'` does not stop it (verified), it
//   gets the parent's header policy on top of the meta one, and its document exists nowhere else, so
//   nothing can load it by URL. The meta policy cannot carry `sandbox` (a header-only directive);
//   the iframe attribute does that.
//
// Links. A frame without script cannot tell this page which link was clicked, and this page may not
// look inside it (no allow-same-origin). A plain link would navigate the frame: the reviewer page's
// `frame-src 'none'` blocks that (ERR_BLOCKED_BY_CSP) but leaves an error page in the frame instead of
// the mail. So every link gets `target="_blank"`: a click asks Chromium for a new window, which the
// frame may ask for (allow-popups) and which goes to main's window-open handler (core's
// main/windows/mail-frame-links.ts). Main always denies the window (the frame stays as it was, no
// BrowserWindow is made) and hands the URL to the system browser after the checks of ctx.openExternal
// (http and https only: a mailto link is not opened, as from the Links list; 3 in 10 s), only when the
// asking frame is a srcdoc frame of this page (the window's focused frame: Electron names no frame).
// Chromium asks only after a real click or Enter (user activation), and nothing of the mail runs to
// ask otherwise (the measured frame's one script posts only a height). A `javascript:` link reaches main as about:blank and is refused there. The link keeps
// its look, with its URL as the tooltip. The page's own Links list (a button of the page, not of the
// frame) opens the same links through the same `open-link` path as the Reader view's links (the host
// opens only a link of the caller's own strings), and lists them in one place.
//
// Height (the kit, not the reviewer's copy). The page cannot look inside the frame (an opaque origin), so a frame
// that should take its document's full height (one scrollbar, the window's) is told it by a script of the kit's
// own: kit/dist/cc-kit-frame.js (src/frame-height.js), which reads no part of the mail and posts only
// { type: 'cc-kit.frame-height', height }. What changes for it, and why it holds:
// - The sandbox adds allow-scripts (FRAME_SANDBOX_MEASURED) and only when the page knows that script's URL; still
//   no allow-same-origin, so the frame's origin stays opaque (no storage, no reach into the page or its port).
// - The meta CSP adds `script-src <that exact URL>`: no 'unsafe-inline', no other file, so inline script, event
//   handlers and javascript: URLs stay blocked even if this walk missed them (it drops them first), and no other
//   file of the plugin can run. The parent's header policy still applies on top (script-src the plugin's own
//   files only), so both policies must allow a script and only that file passes both. Everything else in both
//   policies is unchanged (default-src 'none': no fetch, no connect, no frames).
// - The page takes a height only from this frame's window, with the exact type, as a finite number, clamped to
//   MAX_FRAME_HEIGHT (a taller mail scrolls inside the frame), applies one per animation frame, and at most
//   MAX_HEIGHTS_PER_LOAD per frame document. The script settles by itself (frame-height.js): a mail sized by the
//   frame's own height cannot keep it resizing.
// - One sandbox layer is gone with allow-scripts: Chromium refuses a meta refresh in a sandboxed frame only without
//   it. The walk drops every <meta> of the mail (and the parent's frame-src 'none' blocks a refresh to a URL); a
//   refresh to the frame itself or about:blank could only reload or blank it.
// - Until the first height (and with no script) the frame is about its document's own height, estimated by the walk
//   (`estimate`: text, blocks, pictures), at most 70vh.
// - With no URL (a page that loaded the kit some other way) the frame is as before: no script, a fixed height.
// The body has no padding of its own when the mail is designed (a <style>, a layout width, a background: the walk's
// `designed`): the sender's design fills the paper as it was made. A bare mail (plain paragraphs, font tags) gets the
// paper's margin back (body.cc-kit-bare), or its text would touch the edge.
//
// Pure functions over the DOM node interface, like sanitize.mjs, so test/html.test.js runs them under
// node with fake nodes; the real parser is the app's test/e2e/reviewer-original.spec.ts.

import { safeHref, assetRef, isImageDataUrl } from './sanitize.mjs'

/**
 * The frame's sandbox attribute: every restriction on but popups, the frame's one way to say a link was
 * clicked (main denies the window and opens the checked URL in the system browser; see Links above).
 */
export const FRAME_SANDBOX = 'allow-popups'

/**
 * The sandbox of a measured frame (Height below): scripts too, still an opaque origin (never allow-same-origin).
 * Only the kit's own measuring script can run in it: the meta CSP's script-src is that one URL.
 */
export const FRAME_SANDBOX_MEASURED = 'allow-scripts allow-popups'

/** The tallest the page lets a measured frame grow (px); a taller mail scrolls inside it. */
export const MAX_FRAME_HEIGHT = 20000

/**
 * A measuring script's URL as the frame document may name it in its CSP and its one <script src>, or '' (then no
 * script and no allow-scripts: the fixed-height frame). Absolute, a host-based scheme other than the ones a page
 * could put words in, a path to one file (not a folder, not a bare origin), no '*', and none of the characters that
 * would end a CSP source or an attribute.
 */
export function frameScriptUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return ''
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^\s;,'"<>\\*]+$/i.test(raw)) return ''
  // A CSP source's path is percent-decoded before its trailing '/' is read: an encoded '/' or '\' could end it.
  if (/%2f|%5c/i.test(raw)) return ''
  // One file: a path after the host that does not end in '/' (a CSP source ending in '/' or with no path matches a
  // whole folder or the whole origin; '*' is refused above, a wildcard host or port).
  const rest = raw.slice(raw.indexOf('://') + 3)
  const slash = rest.indexOf('/')
  if (slash <= 0 || rest.endsWith('/')) return ''
  const scheme = raw.slice(0, raw.indexOf(':')).toLowerCase()
  if (['javascript', 'data', 'blob', 'about', 'filesystem'].includes(scheme)) return ''
  // A CSP source matches the path, not the query or fragment: a URL with either is not the one exact file.
  return raw.includes('?') || raw.includes('#') ? '' : raw
}

/**
 * The frame element's `color-scheme` (set by the page on the <iframe> itself): it decides the frame's
 * `prefers-color-scheme`, so a mail's dark-mode rules stay off on the white paper (see BASE_CSS).
 */
export const FRAME_COLOR_SCHEME = 'light'

/** The meta CSP at the top of every frame document (see the header for the header policy it adds to). */
export const ORIGINAL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"

/**
 * The frame's own defaults, before the caller's styles (which may override them): a white "paper"
 * page in light colours whatever the app's theme, and pictures not loaded yet drawn as a dashed box of
 * their declared size (logos and avatars, `data-minor`, kept invisible until then).
 *
 * Light, and light only, because the paper is white: a mail's own `@media (prefers-color-scheme: dark)`
 * rules (a Google Calendar invite's "When", "Guests", names and Yes/No/Maybe) turn its text light grey,
 * and in the app's dark theme they matched, washing the text out on white. What decides that query in
 * a frame is the iframe element's used `color-scheme` in the page (the panel SDK sets the page's root to
 * the theme's kind, and the frame inherited dark), so the page sets `color-scheme: light` on the frame
 * element itself (FRAME_COLOR_SCHEME, review.js). Inside, the meta `color-scheme` and this root rule
 * make the document's own defaults (canvas, form controls, scrollbars) light. `:where(:root)` has no
 * specificity, so a mail's own `html` or `:root` rule, written after, still wins.
 */
export const BASE_CSS =
  ':where(:root){color-scheme:light;background:#fff;color:#202124}' +
  'body{margin:0;padding:0;font:14px/1.5 Arial,Helvetica,sans-serif;overflow-wrap:break-word}' +
  // A bare mail (no design of its own: DESIGN_ATTR, no <style>) keeps the paper's margin; a designed one fills it.
  'body.cc-kit-bare{padding:16px 20px}' +
  'img{max-width:100%}' +
  'img[data-cc-pending]{outline:1px dashed #b4b4b4;outline-offset:-1px;color:#888;font-size:12px}' +
  'img[data-cc-pending][data-minor]{visibility:hidden}'

// Dropped with everything inside: code, embedded documents, form controls, media that loads, head
// elements (a <style> is read apart, below), and the foreign SVG and MathML trees (their own link and
// script rules; an SVG <style> decodes entities, so its text could close our own <style>).
const DROP = new Set([
  'script', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'param', 'noscript', 'noembed',
  'noframes', 'svg', 'math', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'datalist', 'output',
  'meter', 'progress', 'canvas', 'video', 'audio', 'source', 'track', 'picture', 'map', 'area', 'link', 'meta', 'base',
  'title', 'portal', 'slot', 'dialog', 'xmp', 'plaintext', 'marquee', 'keygen', 'image', 'fencedframe', 'search',
])

// Kept as themselves: what a designed mail is made of. Anything else (form, html, body, an unknown
// tag) is unwrapped, its content kept.
const KEEP = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'pre', 'code', 'blockquote', 'div', 'span',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'a', 'img', 'strong', 'em', 'b',
  'i', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'small', 'big', 'font', 'center', 'mark', 'abbr', 'cite', 'q',
  'dfn', 'kbd', 'samp', 'var', 'tt', 'wbr', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'address',
  'figure', 'figcaption', 'details', 'summary', 'dl', 'dt', 'dd', 'bdi', 'bdo', 'time', 'hgroup', 'label', 'fieldset',
  'legend',
])
const VOID = new Set(['br', 'hr', 'img', 'col', 'wbr'])

// Presentational attributes only: no URL-bearing one (src, srcset, background, poster, action,
// formaction, xlink:href, ping, cite...) and no event handler. href and src are handled by tag below.
const ATTRS = new Set([
  'style', 'class', 'id', 'title', 'dir', 'lang', 'align', 'valign', 'bgcolor', 'color', 'face', 'size', 'width', 'height',
  'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'nowrap', 'alt', 'role', 'hidden', 'span', 'start',
  'type', 'reversed', 'headers', 'scope', 'clear', 'hspace', 'vspace', 'open', 'datetime',
])
const ATTR_NAME = /^[a-z][a-z-]*$/
/** An inline style that lays the mail out (a width or a background): a designed mail. */
const DESIGN_STYLE = /(?:^|;)\s*(?:width|min-width|max-width|background|background-color)\s*:/i
/** Attributes that lay a mail out (on anything but a picture, whose width is only its own). */
const DESIGN_ATTRS = new Set(['width', 'bgcolor', 'background'])

const HTML_NS = 'http://www.w3.org/1999/xhtml'
const MAX_DEPTH = 200 // deeper elements are unwrapped (the walk is recursive)
const MAX_NODES = 200000
const MAX_ATTR = 2000
const MAX_STYLE_ATTR = 8000
const MAX_CSS = 512 * 1024 // all <style> text together; past it the original is not shown (Reader instead)
const MAX_LINKS = 200
const MAX_LINK_TEXT = 80
// The estimate of a frame document's height before it is measured (Height): Gmail's numbers for a mail.
const ESTIMATE_BLOCKS = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'br', 'blockquote'])
const ESTIMATE_MIN_PX = 160
const ESTIMATE_BASE_PX = 64
const ESTIMATE_LINE_PX = 24
const ESTIMATE_BLOCK_PX = 28
const ESTIMATE_CHARS_PER_LINE = 80
const ESTIMATE_PICTURE_PX = 160

/** The largest frame document (pictures included, as data: URLs); past it, Reader. */
export const MAX_FRAME_DOC = 16 * 1024 * 1024

const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s) => escText(s).replace(/"/g, '&quot;')

const textOf = (node, depth = 0) => {
  if (node.nodeType === 3) return String(node.nodeValue || '')
  if (node.nodeType !== 1 || depth > MAX_DEPTH) return ''
  let t = ''
  for (const c of node.childNodes || []) t += textOf(c, depth + 1)
  return t
}

/**
 * The frame document of an original, from its inert parse (DOMParser's Document, or a fake node with
 * childNodes): `{ html, links, assets }`, or null when it is over a limit (the caller shows Reader).
 * `asset(id)` gives a loaded picture's data: URL, else null (the picture is a pending box until the
 * document is built again with it). `links`: the document's http(s) and mailto links once each, as
 * `{ href, text }`, for the page's Links list. `assets`: the ids its pictures name, so the page knows
 * which frames to build again when an asset comes.
 */
export function originalDocument(root, { asset = () => null, script = '' } = {}) {
  const measured = frameScriptUrl(script)
  const css = []
  let cssChars = 0
  const links = new Map()
  const assets = new Set()
  // The estimate's counts (Height): text characters, blocks, pictures' heights.
  let chars = 0
  let blocks = 0
  let pictures = 0
  // A layout of its own (Height's estimate and the paper's margin): a <style>, a width, a background.
  let designed = false
  let nodes = 0
  let over = false

  const attrsOf = (node) => {
    const out = new Map()
    for (const a of node.attributes || []) {
      const name = String(a.name).toLowerCase()
      if (!out.has(name)) out.set(name, String(a.value))
    }
    return out
  }

  const write = (node, depth) => {
    let s = ''
    for (const c of node.childNodes || []) {
      if (over) return s
      if (++nodes > MAX_NODES) {
        over = true
        return s
      }
      if (c.nodeType === 3) {
        const t = String(c.nodeValue || '')
        chars += t.replace(/\s+/g, ' ').length
        s += escText(t)
        continue
      }
      if (c.nodeType !== 1) continue // comments, doctypes, processing instructions
      if (c.namespaceURI && c.namespaceURI !== HTML_NS) continue
      const tag = String(c.nodeName).toLowerCase()
      if (tag === 'style') {
        // Read apart and written into the head. `<` cannot close our <style> once escaped as CSS
        // (`\3c `); a parser's style text never holds `</style` anyway, a fake node's might.
        const t = textOf(c).replace(/</g, '\\3c ')
        cssChars += t.length
        if (cssChars > MAX_CSS) over = true
        else css.push(t)
        continue
      }
      if (DROP.has(tag)) continue
      if (tag === 'head') {
        write(c, depth + 1) // only its <style>s come out of it: everything else there is in DROP
        continue
      }
      if (!KEEP.has(tag) || depth >= MAX_DEPTH) {
        s += write(c, depth + 1)
        continue
      }
      if (ESTIMATE_BLOCKS.has(tag)) blocks++
      s += `<${tag}${attrsHtml(tag, c, attrsOf(c))}>`
      if (VOID.has(tag)) continue
      s += write(c, depth + 1)
      s += `</${tag}>`
    }
    return s
  }

  const attrsHtml = (tag, node, a) => {
    const out = []
    for (const [name, value] of a) {
      if (!ATTRS.has(name) || !ATTR_NAME.test(name)) continue
      if (value.length > (name === 'style' ? MAX_STYLE_ATTR : MAX_ATTR)) continue
      if (tag !== 'img' && (DESIGN_ATTRS.has(name) || (name === 'style' && DESIGN_STYLE.test(value)))) designed = true
      out.push([name, value])
    }
    if (tag === 'img') {
      const declared = Number.parseInt(a.get('height') || '', 10)
      pictures += Number.isFinite(declared) && declared > 0 ? Math.min(declared, 2000) : ESTIMATE_PICTURE_PX
      const id = assetRef(a.get('src'), a.get('data-asset'))
      if (id) {
        assets.add(id)
        const url = asset(id)
        if (url && isImageDataUrl(url)) out.push(['src', url])
        else out.push(['data-cc-pending', ''])
        if (a.has('data-minor')) out.push(['data-minor', ''])
      } else if (isImageDataUrl(a.get('src'))) {
        out.push(['src', a.get('src')]) // a picture inside the mail itself (data: image only)
      }
    }
    if (tag === 'a') {
      const href = safeHref(a.get('href'))
      if (href) {
        // target=_blank: a click asks for a popup, which main denies as a window and opens in the
        // system browser after its checks; the frame never navigates.
        out.push(['href', href], ['target', '_blank'], ['rel', 'noopener noreferrer'])
        if (!a.has('title')) out.push(['title', href])
        if (!links.has(href) && links.size < MAX_LINKS) {
          const text = textOf(node).replace(/\s+/g, ' ').trim()
          links.set(href, text.length > MAX_LINK_TEXT ? `${text.slice(0, MAX_LINK_TEXT - 1)}…` : text)
        }
      }
    }
    return out.map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escAttr(v)}"`)).join('')
  }

  const body = write(root, 0)
  if (over) return null
  if (css.length > 0) designed = true
  const html =
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${escAttr(measured ? `${ORIGINAL_CSP}; script-src ${measured}` : ORIGINAL_CSP)}">` +
    '<meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light">' +
    `<style>${BASE_CSS}</style>${css.map((t) => `<style>${t}</style>`).join('')}</head><body${designed ? '' : ' class="cc-kit-bare"'}>${body}` +
    // The measuring script last, after the caller's markup (it runs once the body is parsed).
    (measured ? `<script src="${escAttr(measured)}"></script>` : '') +
    '</body></html>'
  if (html.length > MAX_FRAME_DOC) return null
  const lines = Math.ceil(chars / ESTIMATE_CHARS_PER_LINE)
  const estimate = Math.max(ESTIMATE_MIN_PX, Math.round(ESTIMATE_BASE_PX + lines * ESTIMATE_LINE_PX + blocks * ESTIMATE_BLOCK_PX + pictures))
  return { html, links: [...links].map(([href, text]) => ({ href, text })), assets, measured: !!measured, estimate, designed }
}
