// SPDX-License-Identifier: GPL-3.0-or-later
// The windows themselves: the switcher, the screen color picker, the title bar.
import { z } from 'zod'
import type { ApiContext, ApiHandlers } from './context'

export function windowsHandlers(context: ApiContext) {
  const { deps } = context
  return {
    getAppInfo: () => deps.appInfo,

    hideSwitcher: () => deps.hideSwitcher?.(),

    showSwitcher: () => deps.showSwitcher?.(),

    pickScreenColor: async (...args) => {
      z.tuple([]).parse(args)
      return deps.screenPicker ? deps.screenPicker.pick() : null
    },

    getScreenCapture: (...args) => {
      const [displayId] = z.tuple([z.number().int()]).parse(args)
      return deps.screenPicker?.capture(displayId) ?? null
    },

    finishScreenColorPick: (...args) => {
      const [hex] = z
        .tuple([
          z
            .string()
            .regex(/^#[0-9a-f]{6}$/i)
            .nullable(),
        ])
        .parse(args)
      deps.screenPicker?.finish(hex === null ? null : hex.toLowerCase())
    },

    showAppMenu: (...args) => {
      const [x, y] = z.tuple([z.number().int().min(0), z.number().int().min(0)]).parse(args)
      deps.titleBar?.showMenu(x, y)
    },

    setTitleBarColors: (...args) => {
      const color = z.string().trim().min(1).max(64)
      const [background, symbols] = z.tuple([color, color]).parse(args)
      deps.titleBar?.setColors(background, symbols)
    },
  } satisfies Partial<ApiHandlers>
}
