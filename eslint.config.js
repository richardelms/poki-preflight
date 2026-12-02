import neostandard from 'neostandard'

export default [
  ...neostandard({ ts: true, env: ['browser'], ignores: ['dist/**', '.poki-preflight/**', 'fixtures/**'] }),
  {
    // The in-page scripts run in a browser, not in Node.
    files: ['src/inpage/**/*.js'],
    languageOptions: { sourceType: 'script' }
  }
]
