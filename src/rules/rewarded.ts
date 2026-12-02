/** Rewarded offers: how the button looks, and what the game does when no reward is given. */
import { breaks, excerpt, type RunEvidence } from '../evidence.js'
import type { Problem, Rule } from '../findings.js'

const REQUIREMENTS = 'https://developers.poki.com/guide/requirements-quality'

const each = (runs: RunEvidence[], find: (run: RunEvidence) => Problem[]): Problem[] =>
  runs.flatMap(run => find(run).map(problem => ({ run: run.id, ...problem })))

const HOW_TO_REACH = 'No run pressed a rewarded offer. Add a scenario with "expect": "rewardedBreak" whose last click is the offer.'

/** Words that tell the player an ad could not be shown. The game is meant to say nothing. */
const NO_AD_MESSAGE = /\bno (ad|ads|video|videos|reward)\b|not available|unavailable|ad ?block|try again later|failed to load/i

export const rewardedRules: Rule[] = [
  {
    id: 'rewarded.not-green',
    title: 'A button that starts a rewarded ad is not green.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'rewarded buttons cannot use green color;', note: 'Raised by Poki QA on Crown City 1.0.4.' },
    fix: 'Give rewarded buttons a colour other than green, and keep the standard button beside them at least as large.',
    check: ({ runs }) => {
      const withOffers = runs.filter(run => run.offers.some(offer => offer.colours !== undefined))
      return {
        exercised: withOffers.length > 0,
        why: HOW_TO_REACH,
        problems: each(withOffers, run => run.offers.flatMap((offer): Problem[] => {
          const colours = offer.colours
          // Green when most of what has a colour is green, and enough of the button has a colour for that to be its look.
          if (colours === undefined || colours.coloured < 0.12 || colours.green < 0.5) return []
          const where = offer.canvas ? 'the area pressed' : offer.selector
          return [{
            severity: offer.canvas ? 'review' : 'fail',
            message: `The rewarded button ${offer.canvas ? '(drawn on the canvas) ' : ''}is green: ${where}${offer.text !== '' ? ` "${offer.text}"` : ''}.`,
            key: offer.selector,
            evidence: {
              selector: offer.selector,
              ...(offer.crop !== undefined ? { image: offer.crop } : {}),
              ...(offer.canvas ? { question: 'Is the button in this picture green?' } : {}),
              details: { greenShareOfColour: +colours.green.toFixed(2), colouredShareOfButton: +colours.coloured.toFixed(2), dominantColour: colours.dominant }
            }
          }]
        }))
      }
    }
  },
  {
    id: 'rewarded.video-icon',
    title: 'A button that starts a rewarded ad shows a video icon.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'all reward buttons include prominent 🎬 icons.', note: 'Raised by Poki QA on Crown City 1.0.4.' },
    fix: 'Put a clear video icon (Poki uses the clapper, 🎬) on every button that starts a rewarded ad.',
    check: ({ runs }) => {
      const withOffers = runs.filter(run => run.offers.length > 0)
      return {
        exercised: withOffers.length > 0,
        why: HOW_TO_REACH,
        problems: each(withOffers, run => run.offers.flatMap((offer): Problem[] => {
          if (offer.videoIcon) return []
          const image = offer.crop !== undefined ? { image: offer.crop } : {}
          if (offer.canvas) {
            return [{ severity: 'review', message: 'A rewarded button is drawn on the canvas, so its icon cannot be read from the page.', key: `${offer.selector}:canvas`, evidence: { ...image, question: 'Does the button in this picture show a clear video icon (such as a clapper)?' } }]
          }
          if (offer.pictures > 0) {
            return [{ severity: 'review', message: `The rewarded button ${offer.selector} has a picture on it that could not be recognised as a video icon.`, key: `${offer.selector}:unsure`, evidence: { selector: offer.selector, ...image, question: 'Is the picture on this button a clear video icon (such as a clapper)?' } }]
          }
          return [{ severity: 'fail', message: `The rewarded button ${offer.selector}${offer.text !== '' ? ` "${offer.text}"` : ''} has no icon at all.`, key: offer.selector, evidence: { selector: offer.selector, ...image } }]
        }))
      }
    }
  },
  {
    id: 'rewarded.no-fill-silent',
    title: 'When no rewarded ad can be shown, the game gives no reward and shows no message about it.',
    source: {
      kind: 'doc',
      url: REQUIREMENTS,
      quote: 'avoid displaying custom "ad blocked" messages, Poki manages this communication.',
      note: 'Poki QA asked Crown City 1.0.5 to drop its "No ad available right now" message for the same reason: when rewardedBreak() resolves false, say nothing.'
    },
    fix: 'When rewardedBreak() resolves false, give no reward and show nothing: withdraw the offer or leave the screen as it was.',
    check: ({ runs }) => {
      const reports = (run: RunEvidence) => run.events.filter(event => event.kind === 'screen' && event.name === 'text-after-no-reward')
      const judged = runs.filter(run => reports(run).length > 0)
      return {
        exercised: judged.length > 0,
        why: 'No run had a rewarded ad that gave no reward. A scenario with "expect": "rewardedBreak" is run with a "no-fill" outcome by default.',
        problems: each(judged, run => reports(run).flatMap((report): Problem[] => {
          const added: string[] = report.detail?.added ?? []
          const item = breaks(run).find(candidate => candidate.id === report.detail?.id)
          const timeline = item !== undefined ? excerpt(run, item.requestedAt - 100, report.t + 50) : []
          const message = added.find(text => NO_AD_MESSAGE.test(text))
          if (message !== undefined) return [{ severity: 'fail', message: `After a rewarded ad with nothing to show, the game displayed: "${message}".`, key: message, evidence: { timeline, details: { newText: added } } }]
          if (added.length > 0) return [{ severity: 'review', message: `After a rewarded ad with nothing to show, new text appeared: ${added.slice(0, 4).map(text => `"${text}"`).join(', ')}.`, key: added.join('|'), evidence: { timeline, question: 'Is any of this text a message about the ad not being available? There should be none.', details: { newText: added } } }]
          return []
        }))
      }
    }
  }
]
