// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { isAppPage } from './app-page'

describe('isAppPage', () => {
  const file = 'file:///C:/Program%20Files/Stint/resources/app.asar/out/renderer/index.html'

  it('accepts the bundled page, with or without a view hash', () => {
    expect(isAppPage(file, file, 'win32')).toBe(true)
    expect(isAppPage(`${file}#switcher`, file, 'win32')).toBe(true)
  })

  it('ignores letter case in file paths on Windows only', () => {
    const lower = file.replace('C:/Program%20Files/Stint', 'c:/program%20files/stint')
    expect(isAppPage(lower, file, 'win32')).toBe(true)
    expect(isAppPage(lower, file, 'darwin')).toBe(false)
  })

  it('accepts the dev server page', () => {
    expect(isAppPage('http://localhost:5173/#overlay', 'http://localhost:5173', 'darwin')).toBe(
      true,
    )
  })

  it('refuses anything else', () => {
    expect(isAppPage('file:///C:/Users/x/evil.html', file, 'win32')).toBe(false)
    expect(isAppPage('https://example.com/', file, 'win32')).toBe(false)
    expect(isAppPage('http://localhost:5174/', 'http://localhost:5173', 'darwin')).toBe(false)
    expect(isAppPage('', file, 'win32')).toBe(false)
  })
})
