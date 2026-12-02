/**
 * The result of a check, as one document: written for an agent to read first (TOON by default, as Poki's own CLI
 * does, or JSON), with a plain summary on stderr for a person watching.
 */
import { encode } from '@toon-format/toon'
import type { Evidence } from './evidence.js'
import type { Finding, Judgement, RuleReport } from './findings.js'

export type Format = 'toon' | 'json'

export interface Report {
  data: {
    /** `fail` if any rule failed; `pass` otherwise, even with warnings and things to review. */
    result: 'pass' | 'fail'
    counts: { fail: number, warn: number, review: number, passed: number, notChecked: number }
    build: { source: string, files: number, totalBytes: number, zipBytes?: number }
    findings: Finding[]
    rules: RuleReport[]
    runs: Array<{ id: string, scenario?: string, ads: string, loaded: boolean, steps: string, timeline?: string, screenshot?: string }>
  }
  meta: { tool: string, version: string, config: string | null, outDir: string, durationMs: number, notes: string[] }
}

export function buildReport (evidence: Evidence, judgement: Judgement, meta: Report['meta']): Report {
  const count = (status: string): number => judgement.rules.filter(rule => rule.status === status).length
  const findings = (severity: string): number => judgement.findings.filter(finding => finding.severity === severity).length
  return {
    data: {
      result: findings('fail') > 0 ? 'fail' : 'pass',
      counts: { fail: findings('fail'), warn: findings('warn'), review: findings('review'), passed: count('pass'), notChecked: count('not-checked') },
      build: { source: evidence.build.source, files: evidence.build.files.length, totalBytes: evidence.build.totalBytes, ...(evidence.build.zipBytes !== undefined ? { zipBytes: evidence.build.zipBytes } : {}) },
      findings: judgement.findings,
      rules: judgement.rules,
      runs: evidence.runs.map(run => {
        const failed = run.steps.find(step => !step.ok)
        return {
          id: run.id,
          ...(run.scenario !== undefined ? { scenario: run.scenario } : {}),
          ads: run.ads,
          loaded: run.loaded,
          steps: failed !== undefined ? `stopped: ${failed.problem ?? 'a step failed'}` : run.steps.length === 0 ? 'none' : `${run.steps.length} ok`,
          ...(run.timelineFile !== undefined ? { timeline: run.timelineFile } : {}),
          ...(run.screenshot !== undefined ? { screenshot: run.screenshot } : {})
        }
      })
    },
    meta
  }
}

export function render (value: unknown, format: Format): string {
  const text = format === 'json' ? JSON.stringify(value, null, 2) : encode(value, { delimiter: '\t' })
  return text.endsWith('\n') ? text : `${text}\n`
}

const MARK: Record<string, string> = { fail: 'FAIL  ', warn: 'warn  ', review: 'review', pass: 'pass  ', 'not-checked': '  --  ' }

/** A short account for a person: one line per rule, then what to do about each finding. */
export function summary (report: Report): string {
  const lines: string[] = []
  for (const rule of report.data.rules) lines.push(`${MARK[rule.status] ?? rule.status}  ${rule.id}${rule.status === 'not-checked' && rule.note !== undefined ? `  (${rule.note})` : ''}`)
  lines.push('')
  for (const finding of report.data.findings) {
    lines.push(`${finding.severity.toUpperCase()} ${finding.rule}: ${finding.message}`)
    for (const line of finding.evidence.timeline ?? []) lines.push(`      ${line}`)
    if (finding.evidence.image !== undefined) lines.push(`      picture: ${finding.evidence.image}`)
    if (finding.evidence.question !== undefined) lines.push(`      to decide: ${finding.evidence.question}`)
    lines.push(`      fix: ${finding.fix}`)
    lines.push('')
  }
  const { counts } = report.data
  lines.push(`${report.data.result.toUpperCase()}: ${counts.fail} failed, ${counts.warn} warnings, ${counts.review} to review, ${counts.passed} rules passed, ${counts.notChecked} not checked`)
  return lines.join('\n') + '\n'
}
