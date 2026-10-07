// Where a Markdown document's link or picture points, as a path on this PC (preview.ts). Kept apart from the preview
// so it can be tested without a page.

/**
 * A Markdown link / image target as a local path: relative to the document's folder, or an absolute drive path.
 * Network locations (UNC, file://host/…) give null — loading them would make Windows sign in to that server.
 * `sameDrive` (pictures, which load as soon as the document is shown): an absolute path only on the document's own
 * drive — "Z:\x.png" in a downloaded README would otherwise reach a mapped network drive, another disk, a card.
 */
export function localTarget(dir: string, href: string, sameDrive = false): string | null {
  let h = href.replace(/[?#].*$/, '')
  try {
    h = decodeURIComponent(h)
  } catch {
    /* keep as written */
  }
  const fileUrl = h.match(/^file:(\/*)(.*)$/i)
  if (fileUrl) {
    // file:///C:/x is local; file://server/share/x is not
    if (fileUrl[1].length !== 3 && fileUrl[1].length !== 1) return null
    h = fileUrl[2]
  }
  h = h.replace(/\//g, '\\')
  if (!h || h.startsWith('\\\\')) return null
  if (/^[A-Za-z]:\\/.test(h)) return !sameDrive || h.slice(0, 2).toLowerCase() === dir.slice(0, 2).toLowerCase() ? h : null
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return null // some other scheme
  if (h.startsWith('\\')) {
    // root-relative: the root of the document's drive, or of its share (\\server\share) — never "\\" + the path,
    // which a document on a share would turn into another server's name ("/attacker/x.png" → \\\attacker\x.png)
    const share = /^\\\\[^\\]+\\[^\\]+/.exec(dir)
    if (share) return share[0] + h
    return /^[A-Za-z]:/.test(dir) ? dir.slice(0, 2) + h : null
  }
  return dir.endsWith('\\') ? dir + h : dir + '\\' + h
}
