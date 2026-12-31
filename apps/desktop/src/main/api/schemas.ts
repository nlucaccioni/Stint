// SPDX-License-Identifier: GPL-3.0-or-later
// Shapes checked in more than one group of handlers.
import { z } from 'zod'

export const id = z.string().min(1).max(100)
export const time = z.number().int().nonnegative()
export const note = z.string().max(10_000)
