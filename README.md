# poki-preflight

Check a web game build against [Poki](https://poki.com)'s rules before you upload it.

```sh
npx poki-preflight check ./dist
```

It opens the build in headless Chrome, swaps the Poki SDK for a local stand-in that records every call, plays the
game through the moments that matter (start, pause, replay, a rewarded offer), and reports each rule the build
breaks, with the proof, the rule's source and the fix. Nothing is uploaded and no login is needed.

It is written for coding agents first. The result is one structured document (TOON by default, JSON on request),
the same convention as Poki's own [`@poki/cli`](https://github.com/poki/poki-cli). People get a plain summary on
stderr.

> An independent tool. Not made or endorsed by Poki. Poki's QA makes the final call on every game.

## Why

Poki's CLI gives an agent the remote half of the job: Inspector uploads, versions, playtests, analytics. The local
half was missing. An agent could upload a build but had no way to tell beforehand whether it would be sent back.

Most of what gets a build sent back can be seen by a machine: an ad break that was not asked for after a pause, a
rewarded button in the wrong colour, a message Poki wants left unsaid, a link that will not open from Poki's frame.
This tool looks for those, so a review round is spent on the game and not on the checklist.

## Proven on a released game

[Crown City](https://poki.com/en/g/crown-city), a game live on Poki, went through four rounds of Poki QA between versions 1.0.4 and 1.0.7. Run against
the exact packages that were uploaded, the tool flags what QA raised on each one, and stops flagging it in the
release that fixed it:

| Rule | 1.0.4 | 1.0.5 | 1.0.6 | 1.0.7 |
| --- | :-: | :-: | :-: | :-: |
| `ads.break-before-resume` | ❌ fail | ✅ | ✅ | ✅ |
| `rewarded.not-green` | ❌ fail | ✅ | ✅ | ✅ |
| `rewarded.video-icon` | ❌ fail | ✅ | ✅ | ✅ |
| `rewarded.no-fill-silent` | ❌ fail | ❌ fail | ✅ | ✅ |
| `links.into-package` | ❌ fail | ❌ fail | ❌ fail | ✅ |
| `ui.still-buttons` | ⚠️ warn | ⚠️ warn | ✅ | ✅ |
| `links.external-via-sdk` | ✅ | ✅ | ✅ | ⚠️ warn |
| every other rule (17) | ✅ | ✅ | ✅ | ✅ |

What QA asked for, from the game's release notes:

- **1.0.5** "Ask Poki for an ad break when the player closes the settings menu during a round, which unpauses it,
  and when they come back after dying" and "Draw the two ad buttons […] in blue with a clapper on each, never green".
- **1.0.6** "Stop the buttons at the end of a round from pulsing" and "Show nothing when no ad is ready […] without
  the 'No ad available right now' message".
- **1.0.7** "Link the menu's Privacy policy to the published policy. It opened the copy inside the game package,
  which Poki serves only inside its own frame, so a new tab showed 'Sorry, you have been blocked'".

The rewarded buttons as the tool saw them in 1.0.4, and the shop button in 1.0.5:

| 1.0.4 shop | 1.0.4 results | 1.0.5 shop |
| --- | --- | --- |
| ![A green button reading "Watch an ad for +150 coins" with no icon](docs/crown-city-1.0.4-shop-button.png) | ![A green button with a clapper reading "Double your coins +20"](docs/crown-city-1.0.4-results-button.png) | ![A blue button with a clapper reading "Watch an ad for +150 coins"](docs/crown-city-1.0.5-shop-button.png) |

The respawn case was caught without being scripted: left alone for a full round, the player was killed, and the
timeline shows `gameplayStop()` then `gameplayStart()` three seconds later with no break between.

The config and the full result are in [`examples/crown-city`](examples/crown-city).

## Install

Node 22 or newer, and Chrome or Chromium on the machine (set `CHROME_PATH` if it is somewhere unusual).

```sh
npm install --save-dev poki-preflight
```

## Use

```sh
npx poki-preflight check <build folder or zip>   # every rule
npx poki-preflight run --only "<scenario>"       # one scenario: print what the game told the SDK
npx poki-preflight rules                         # every rule, its source and its fix
npx poki-preflight init                          # write a starter poki-preflight.json
```

`check` exits 0 when no rule failed, 1 when one did, 2 when the tool could not run. Screenshots, the picture of
each rewarded button and a timeline for every run are written to `.poki-preflight/`.

Options: `--format toon|json`, `--config <path>`, `--out <dir>`, `--only <scenario>` (repeatable), `--quiet`.

### What a finding looks like

From a real run (`--format json`):

```json
{
  "rule": "rewarded.no-fill-silent",
  "severity": "fail",
  "message": "After a rewarded ad with nothing to show, the game displayed: \"No ad available right now\".",
  "fix": "When rewardedBreak() resolves false, give no reward and show nothing: withdraw the offer or leave the screen as it was.",
  "source": {
    "kind": "doc",
    "url": "https://developers.poki.com/guide/requirements-quality",
    "quote": "avoid displaying custom \"ad blocked\" messages, Poki manages this communication."
  },
  "evidence": {
    "timeline": [
      "   2.73s  input pointerdown on #shopad",
      "   2.73s  input click on #shopad",
      "   2.73s  PokiSDK.rewardedBreak(\"[function]\")",
      "   2.73s  ad requested: rewarded (no-fill)",
      "   2.73s  step: wait for PokiSDK.rewardedBreak()",
      "   2.84s  ad finished: rewarded (no-fill) → false"
    ],
    "details": { "newText": ["No ad available right now"] }
  },
  "runs": ["shop-reward-no-fill"]
}
```

Three severities:

- **fail** breaks a rule Poki states.
- **warn** is likely to be raised in review, or is a recommendation not followed.
- **review** is something the tool cannot judge. It gives a picture and a question for someone, or some agent, who
  can: "Does the button in this picture show a clear video icon?"

A rule that no run exercised is reported as **not-checked**, with what would exercise it. It is never counted as
passed.

## The config

With no config, the tool loads the game and checks what that shows: the SDK is loaded, loading finishes, play is
not reported before the player does anything, nothing is fetched from other hosts, the game survives blocked
storage, it fits Poki's frame sizes, and the package itself is sound.

To check ad breaks and rewarded offers it has to get to them. `poki-preflight.json` says how:

```json
{
  "build": "./dist",
  "seed": { "tutorial-done": "1" },
  "ready": [
    { "click": { "selector": "#play" } },
    { "waitForSdk": "gameplayStart" }
  ],
  "scenarios": [
    {
      "name": "pause and unpause",
      "expect": "commercialBreak",
      "steps": [
        { "waitMs": 1500 },
        { "press": "Escape" },
        { "waitForSdk": "gameplayStop" },
        { "press": "Escape" },
        { "waitForSdk": "gameplayStart" }
      ]
    },
    {
      "name": "rewarded offer in the shop",
      "from": "menu",
      "expect": "rewardedBreak",
      "steps": [
        { "click": { "selector": "#shop" } },
        { "click": { "selector": "#watch-ad" } },
        { "waitForSdk": "rewardedBreak" }
      ]
    }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `build` | The folder that holds `index.html`, or a ZIP of it, relative to the config. |
| `seed` | localStorage values every run starts with, for example to skip a tutorial. |
| `ready` | Steps from the first screen into play. |
| `scenarios[].from` | `play` (default: after `ready`) or `menu` (from the first screen). |
| `scenarios[].expect` | The break the scenario exists to reach: `commercialBreak` or `rewardedBreak`. |
| `scenarios[].ads` | What the ad does, one run each: `fill`, `no-fill`, `reject`, `hang`, `slow`. Default `fill`; a rewarded scenario also gets `no-fill`. |
| `scenarios[].timeoutMs` | How long the scenario may take. Default 60 s. |
| `ignore` | `{ "rule", "reason" }` pairs. A reason is required. |

Steps:

| Step | Does |
| --- | --- |
| `{ "click": { "selector": "#play" } }` | A real click (a tap on a phone) on an element. |
| `{ "click": { "x": 0.5, "y": 0.8 } }` | A real click at a point, as fractions of the frame. For games drawn on a canvas. |
| `{ "press": "Escape" }` | A real key press, by `KeyboardEvent.code`. |
| `{ "waitForSdk": "gameplayStart" }` | Waits until the game calls that SDK method. |
| `{ "waitFor": "#result" }` | Waits until an element is on screen. |
| `{ "waitForBreakEnd": true }` | Waits until the ad break in progress is over. |
| `{ "waitMs": 1500 }` | Waits. |

Every wait takes a `timeoutMs`. Prefer waiting on what the game tells the SDK to waiting on time.

A scenario that expects `rewardedBreak` should end with the click on the offer. That click is how the tool knows
which button to judge: it takes the element under the last real press before `rewardedBreak()` was called, and
reads its colour from the pixels of a screenshot taken just before the press.

## Rules

| Rule | What must hold | From |
| --- | --- | --- |
| `sdk.loaded` | The game loads the Poki SDK. | [Poki guide](https://developers.poki.com/guide/sdk-html5) |
| `sdk.loading-finished` | `gameLoadingFinished()` is called once, when the game is ready to be played. | [Poki guide](https://developers.poki.com/guide/sdk-overview) |
| `sdk.gameplay-start-on-input` | The first `gameplayStart()` follows something the player did, never the page loading. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `sdk.no-repeated-events` | `gameplayStart()` and `gameplayStop()` alternate: neither is called twice in a row. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `sdk.no-rapid-restart` | `gameplayStart()` does not follow `gameplayStop()` within 50 ms. | SDK behaviour |
| `sdk.measure-arguments` | Every `measure()` call has arguments the SDK accepts. | SDK behaviour |
| `ads.break-before-resume` | When play resumes after a stop (unpause, respawn, next level, replay), a commercial break is asked for first. | [Poki guide](https://developers.poki.com/guide/sdk-overview) |
| `ads.stop-before-break` | Play is stopped before a break is asked for. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `ads.no-events-during-break` | No gameplay events and no second break while a break is running. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `ads.silent-during-break` | The game makes no sound while an ad plays. | [Poki guide](https://developers.poki.com/guide/sdk-html5) |
| `rewarded.not-green` | A button that starts a rewarded ad is not green. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `rewarded.video-icon` | A button that starts a rewarded ad shows a video icon. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `rewarded.no-fill-silent` | When no rewarded ad can be shown, the game gives no reward and shows no message about it. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `links.into-package` | No link a player can press opens a file from the game package. | Poki QA review |
| `links.external-via-sdk` | Links that leave the game open through `PokiSDK.openExternalLink()`. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `ui.still-buttons` | Buttons do not pulse or move endlessly on menus, pause and results screens. | Poki QA review |
| `display.fits-frame` | The game fills its frame without scrolling at Poki's three desktop sizes and on a phone. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `package.index-html` | `index.html` is at the root of the package. | Poki CLI |
| `package.no-dev-files` | No source maps, TypeScript sources or system files are in the package. | own check |
| `package.relative-urls` | HTML and CSS refer to the package's files by relative paths. | own check |
| `package.size` | The whole game is at most 8 MB and what loads before play is at most 5 MB. | [Poki guide](https://developers.poki.com/guide/web-engine) |
| `network.no-external-requests` | The game requests nothing from other hosts. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |
| `runtime.no-errors` | The game throws no uncaught errors. | own check |
| `storage.blocked-ok` | The game loads when the browser refuses storage. | [Poki guide](https://developers.poki.com/guide/requirements-quality) |

`npx poki-preflight rules` prints the same list with the sentence each rule quotes from Poki's guide and its fix.
Two rules come from QA feedback and are not in the public guide; they say so and stay at `warn` or cite the review.

## How it works

1. **The build is served as Poki serves it**: from a nested folder, so a path that starts with `/` breaks here as
   it would there. A ZIP is unpacked first; a single wrapping folder is stepped into.
2. **The SDK is replaced.** Requests to `game-cdn.poki.com` are answered with a stand-in that has the real SDK's
   shape, read from Poki's live script: the same methods, the same promises, the same `measure()` checks. It fetches
   no ads and sends nothing. What each ad break does is scripted by the run: it plays, there is none, it fails, it
   never ends. Every other request to another host is refused, as on Poki.
3. **A probe runs in the page before the game's own code.** It records real input and what was under it, listens
   to what the game sends to the speakers (so silence during an ad can be checked with Chrome muted), and reads what
   is on screen: visible text, visible links, animations that never end.
4. **Input is real.** Clicks, taps and keys go through Chrome's input pipeline, so they are trusted events and
   count as the player's own, which is what `gameplayStart()` and audio both depend on.
5. **Everything lands on one timeline**, and rules are pure functions of it. That is why each rule can be unit
   tested without a browser, and why a finding can show the exact moments that prove it.

No Playwright or Puppeteer: Chrome is driven over the DevTools protocol directly. Two runtime dependencies.

## For coding agents

[`skill/SKILL.md`](skill/SKILL.md) is a Claude Code skill that teaches the whole loop: build, check, fix, re-check,
add scenarios for what was not checked, look at `review` pictures, then hand a clean build to Poki's CLI for
Inspector and playtests. Copy the folder to `.claude/skills/poki-preflight/` in a game's repository.

It keeps to the rules Poki's CLI sets for agents: an agent never runs `poki auth login`, and anything that changes
the game on Poki waits for the developer's go-ahead.

## Limits

- **No real ads.** The stand-in proves the game asks for breaks at the right moments and behaves during them. It
  says nothing about ad delivery or revenue. Use Poki Inspector for that.
- **Chrome on a desktop.** Phone sizes are emulated, not a physical phone, and Safari is not covered.
- **Canvas-only interfaces.** A button painted on a canvas has no element to read, so its colour and icon come back
  as `review` with a picture, not as a verdict.
- **It only sees where it is taken.** A break point no scenario reaches is not checked, and the report says so.
- **English messages.** The "no ad" message check looks for English wording; other new text is sent for review.
- **Input during ads is not tested.** The guide asks for input to be disabled during a break; this tool checks the
  SDK events and the sound, not whether keys still move the player.
- **Rules follow Poki's guide as read in December 2026.** The guide changes. Each finding links its source so it can
  be checked.

## Develop

```sh
pnpm install
pnpm test        # rule unit tests, and every rule against fixtures/sample-game in real Chrome
pnpm lint && pnpm typecheck
pnpm cli check fixtures/sample-game --config fixtures/sample-game/poki-preflight.json
```

`fixtures/sample-game` is a small game that follows the rules, with switches that each break one. The browser test
checks it clean, then turns each switch on and expects exactly that rule to trip.

## Licence

MIT

## Part 2 tools

`performance`, `startup`, `economics` and the loopback-only `crown-load` adapter are documented in [Diagnostics](docs/diagnostics.md). These commands emit versioned JSON for the separate interactive pages.
