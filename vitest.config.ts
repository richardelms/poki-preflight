import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The browser tests each drive a Chrome of their own; a few at a time keeps timings honest.
    maxConcurrency: 3
  }
})
