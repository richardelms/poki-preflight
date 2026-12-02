#!/usr/bin/env node
/**
 * Puts the four releases' reports side by side: one row per rule that any release did not pass, one column per
 * release. Writes matrix.json and matrix.md beside this file.
 *
 * Usage: node matrix.mjs <folder holding 1.0.4/report.json … 1.0.7/report.json, as run-all.sh writes them>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const VERSIONS = ['1.0.4', '1.0.5', '1.0.6', '1.0.7']
const folder = process.argv[2]
if (folder === undefined) throw new Error('usage: node matrix.mjs <folder of reports>')

const reports = Object.fromEntries(VERSIONS.map(version => [version, JSON.parse(readFileSync(join(folder, version, 'report.json'), 'utf8')).data]))
const first = reports[VERSIONS[0]]

const rules = first.rules.map(rule => ({
  id: rule.id,
  title: rule.title,
  status: Object.fromEntries(VERSIONS.map(version => [version, reports[version].rules.find(item => item.id === rule.id)?.status ?? 'missing'])),
  findings: Object.fromEntries(VERSIONS.map(version => [version, reports[version].findings.filter(finding => finding.rule === rule.id).map(finding => finding.message)]))
}))

const matrix = {
  game: 'Crown City',
  versions: VERSIONS,
  counts: Object.fromEntries(VERSIONS.map(version => [version, reports[version].counts])),
  rules
}
const here = new URL('.', import.meta.url).pathname
writeFileSync(join(here, 'matrix.json'), JSON.stringify(matrix, null, 2) + '\n')

const MARK = { fail: '❌ fail', warn: '⚠️ warn', review: '👀 review', pass: '✅', 'not-checked': '–' }
const lines = [
  `| Rule | ${VERSIONS.join(' | ')} |`,
  `| --- | ${VERSIONS.map(() => ':-:').join(' | ')} |`,
  ...rules.filter(rule => VERSIONS.some(version => rule.status[version] !== 'pass')).map(rule => `| \`${rule.id}\` | ${VERSIONS.map(version => MARK[rule.status[version]] ?? rule.status[version]).join(' | ')} |`),
  `| every other rule (${rules.filter(rule => VERSIONS.every(version => rule.status[version] === 'pass')).length}) | ${VERSIONS.map(() => '✅').join(' | ')} |`
]
writeFileSync(join(here, 'matrix.md'), lines.join('\n') + '\n')
process.stdout.write(lines.join('\n') + '\n')
