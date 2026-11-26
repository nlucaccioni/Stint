// SPDX-License-Identifier: GPL-3.0-or-later
// Whether a URL is Stint's own renderer page. IPC calls are only answered for
// that page, so anything else that ends up in a window (it shouldn't: navigation
// is blocked) can't reach the API.

/**
 * True if `url` is the page at `page`, ignoring the hash (which picks the view)
 * and any query. File paths compare case-insensitively on Windows, where
 * C:\Users and c:\users are the same folder.
 */
export function isAppPage(url: string, page: string, platform: NodeJS.Platform): boolean {
  let a: URL
  let b: URL
  try {
    a = new URL(url)
    b = new URL(page)
  } catch {
    return false
  }
  if (a.protocol !== b.protocol) return false
  if (a.protocol !== 'file:') return a.origin === b.origin && a.pathname === b.pathname
  const path = (u: URL) => {
    const p = decodeURIComponent(u.pathname)
    return platform === 'win32' ? p.toLowerCase() : p
  }
  return a.host === b.host && path(a) === path(b)
}
