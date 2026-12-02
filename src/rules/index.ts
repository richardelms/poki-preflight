import type { Rule } from '../findings.js'
import { adRules } from './ads.js'
import { packageRules } from './package.js'
import { rewardedRules } from './rewarded.js'
import { screenRules } from './screen.js'
import { sdkRules } from './sdk.js'

/** Every rule, in the order they are reported. */
export const RULES: Rule[] = [...sdkRules, ...adRules, ...rewardedRules, ...screenRules, ...packageRules]
