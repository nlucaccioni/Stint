// SPDX-License-Identifier: GPL-3.0-or-later
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../src/components/ConfirmDialog'
import { all, button, click, render } from './render'

function open(onConfirm: () => Promise<unknown>) {
  const onClose = vi.fn()
  render(
    <ConfirmDialog
      title="Delete It?"
      confirmLabel="Delete"
      danger
      onConfirm={onConfirm}
      onClose={onClose}
    >
      It will be gone.
    </ConfirmDialog>,
  )
  return onClose
}

it('runs the action once, and can’t be clicked again while it runs', async () => {
  let finish = () => {}
  const onConfirm = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
  const onClose = open(onConfirm)
  click('Delete')
  expect(button('Delete').disabled).toBe(true)
  click('Delete')
  await act(async () => finish())
  expect(onConfirm).toHaveBeenCalledTimes(1)
  // Backing out can have its own effect, so confirming never counts as that.
  expect(onClose).not.toHaveBeenCalled()
})

it('stays open and says why if the action fails', async () => {
  const onClose = open(async () => {
    throw new Error('It has billed time.')
  })
  await act(async () => click('Delete'))
  expect(all('[role=alert]').map((e) => e.textContent)).toEqual(['It has billed time.'])
  expect(button('Delete').disabled).toBe(false)
  expect(onClose).not.toHaveBeenCalled()
})

it('Cancel closes without running it', () => {
  const onConfirm = vi.fn(async () => {})
  const onClose = open(onConfirm)
  click('Cancel')
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
})
