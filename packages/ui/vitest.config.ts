// SPDX-License-Identifier: GPL-3.0-or-later
import { defineConfig } from 'vitest/config'

// happy-dom is a simulated browser page: enough to render components and click
// them, but it does no layout, so how things look isn't tested here.
export default defineConfig({
  test: { environment: 'happy-dom', include: ['test/**/*.test.tsx'] },
})
