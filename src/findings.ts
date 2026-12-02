/**
 * What a rule is and what it reports. A finding is written for whoever fixes it, person or agent: what is wrong,
 * the proof, where the rule comes from, and what to change.
 */
import type { Evidence } from './evidence.js'

/**
 * `fail`: breaks a rule Poki states. `warn`: likely to be raised in review, or a recommendation not followed.
 * `review`: the tool cannot judge it; a picture and a question are given for someone who can.
 */
export type Severity = 'fail' | 'warn' | 'review'

export interface Source {
  /**
   * `doc`: Poki's developer guide. `sdk`: what Poki's SDK script does. `cli`: what Poki's upload accepts.
   * `qa`: feedback from a Poki QA review. `tool`: this tool's own check, not a rule Poki has written down.
   */
  kind: 'doc' | 'sdk' | 'cli' | 'qa' | 'tool'
  url?: string
  quote?: string
  note?: string
}

export interface FindingEvidence {
  /** The moments that show it, as lines of the run's timeline. */
  timeline?: string[]
  url?: string
  file?: string
  selector?: string
  /** A picture to look at, and what to decide from it. */
  image?: string
  question?: string
  details?: Record<string, unknown>
}

/** One thing a rule found wrong in one run (or in the package). */
export interface Problem {
  severity: Severity
  message: string
  evidence?: FindingEvidence
  /** The run it was seen in. */
  run?: string
  /** Problems with the same key are one finding seen in several runs. Defaults to the message. */
  key?: string
}

export interface Outcome {
  /** False when no run gave the rule anything to judge: that is "not checked", never "passed". */
  exercised: boolean
  /** Why it was not exercised, and what would exercise it. */
  why?: string
  problems: Problem[]
}

export interface Rule {
  id: string
  /** What must hold, in a sentence. */
  title: string
  source: Source
  /** What to change when it does not hold. */
  fix: string
  check: (evidence: Evidence) => Outcome
}

export interface Finding {
  rule: string
  severity: Severity
  message: string
  fix: string
  source: Source
  evidence: FindingEvidence
  /** Every run it was seen in. */
  runs: string[]
}

export type RuleStatus = 'fail' | 'warn' | 'review' | 'pass' | 'not-checked'

export interface RuleReport {
  id: string
  title: string
  status: RuleStatus
  /** For `not-checked`: why, and what would check it. */
  note?: string
}

const RANK: Record<Severity, number> = { fail: 3, warn: 2, review: 1 }

export interface Judgement {
  findings: Finding[]
  rules: RuleReport[]
}

export interface Ignore { rule: string, reason: string }

export function judge (rules: Rule[], evidence: Evidence, ignore: Ignore[] = []): Judgement {
  const findings: Finding[] = []
  const reports: RuleReport[] = []
  for (const rule of rules) {
    const ignored = ignore.find(item => item.rule === rule.id)
    if (ignored !== undefined) {
      reports.push({ id: rule.id, title: rule.title, status: 'not-checked', note: `ignored in the config: ${ignored.reason}` })
      continue
    }
    const outcome = rule.check(evidence)
    const merged = new Map<string, Finding>()
    for (const problem of outcome.problems) {
      const key = problem.key ?? problem.message
      const known = merged.get(key)
      if (known === undefined) {
        merged.set(key, { rule: rule.id, severity: problem.severity, message: problem.message, fix: rule.fix, source: rule.source, evidence: problem.evidence ?? {}, runs: problem.run !== undefined ? [problem.run] : [] })
      } else {
        if (problem.run !== undefined && !known.runs.includes(problem.run)) known.runs.push(problem.run)
        // The worst showing of the same problem is the one reported.
        if (RANK[problem.severity] > RANK[known.severity]) { known.severity = problem.severity; known.evidence = problem.evidence ?? {} }
      }
    }
    const found = [...merged.values()]
    findings.push(...found)
    const worst = found.reduce<Severity | null>((most, finding) => most === null || RANK[finding.severity] > RANK[most] ? finding.severity : most, null)
    if (worst !== null) reports.push({ id: rule.id, title: rule.title, status: worst })
    else if (outcome.exercised) reports.push({ id: rule.id, title: rule.title, status: 'pass' })
    else reports.push({ id: rule.id, title: rule.title, status: 'not-checked', ...(outcome.why !== undefined ? { note: outcome.why } : {}) })
  }
  findings.sort((a, b) => RANK[b.severity] - RANK[a.severity])
  return { findings, rules: reports }
}
