// SPDX-License-Identifier: GPL-3.0-or-later
// Opening the dropdowns and ⋯ menus, and moving through them with the keyboard.
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ProjectPicker } from '../src/billing/ProjectPicker'
import { Menu } from '../src/components/Menu'
import { Select } from '../src/components/Select'
import { all, client, project, render } from './render'

const list = () => all('[popover]')[0]!
const focused = () => document.activeElement?.textContent?.trim()

function open() {
  const event = Object.assign(new Event('toggle'), { newState: 'open', oldState: 'closed' })
  act(() => list().dispatchEvent(event))
}

/** Presses each key in turn, and says what had focus after each. */
function press(...keys: string[]) {
  return keys.map((key) => {
    act(() =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
    )
    return focused()
  })
}

/** The button opens the list, which is placed against it. */
function expectWired() {
  const trigger = all('[popovertarget]')[0]!
  expect(trigger.getAttribute('popovertarget')).toBe(list().id)
  expect(list().id).not.toBe('')
}

describe('Select', () => {
  const options = ['One', 'Two', 'Three'].map((label) => ({ value: label, label }))

  it('opens on the chosen option, and the arrows stop at the ends', () => {
    render(<Select value="Two" options={options} onChange={() => {}} />)
    expectWired()
    open()
    expect(focused()).toBe('Two')
    expect(press('ArrowDown', 'ArrowDown', 'Home', 'ArrowUp', 'End', 'x')).toEqual([
      ...['Three', 'Three', 'One', 'One', 'Three', 'Three'],
    ])
  })

  it('opens on the first option when none is chosen', () => {
    render(<Select value="" options={options} onChange={() => {}} />)
    open()
    expect(focused()).toBe('One')
  })
})

it('ProjectPicker moves through clients and projects alike, stopping at the ends', () => {
  const site = project({ id: 'Site', clientId: 'Acme' })
  const app = project({ id: 'App', clientId: 'Acme' })
  render(
    <ProjectPicker
      options={[{ client: client({ id: 'Acme' }), projects: [site, app] }]}
      value={{ clientId: 'Acme', projectIds: new Set(['App']) }}
      onChange={() => {}}
    />,
  )
  expectWired()
  open()
  expect(focused()).toBe('App')
  expect(press('ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'End', 'Home')).toEqual([
    ...['App', 'Site', 'Acme', 'Acme', 'App', 'Acme'],
  ])
})

it('Menu wraps around, and skips what’s disabled', () => {
  const onSelect = vi.fn()
  render(
    <Menu
      label="Actions"
      items={[
        { label: 'Move Up', onSelect, disabled: true },
        { label: 'Edit', onSelect },
        { label: 'Archive', onSelect, disabled: true },
        { label: 'Delete', onSelect },
      ]}
    />,
  )
  expectWired()
  open()
  expect(focused()).toBe('Edit')
  expect(press('ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End')).toEqual([
    ...['Delete', 'Edit', 'Delete', 'Edit', 'Delete'],
  ])
})
