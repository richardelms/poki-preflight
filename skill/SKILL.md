---
name: poki-preflight
description: Check a web game against Poki's rules before uploading it, fix what fails, and carry a clean build through Poki's own CLI to Inspector and playtests. Use when working on a game for Poki and the user asks to check, test, QA, upload, release or submit a build, asks whether a build would pass Poki's review, asks why Poki QA rejected something, or changes anything that touches the Poki SDK, ad breaks, rewarded ads, loading, links or saves.
---

# Poki preflight

`poki-preflight` runs the built game in headless Chrome with a stand-in for the Poki SDK and reports every rule it
breaks. It is local: nothing is uploaded and no login is needed. Poki's own CLI (`@poki/cli`) does the remote half:
Inspector, versions, playtests, analytics. Use preflight first, then Poki's CLI.

## The loop

1. **Build** the game the way it is built for Poki (the project's own build command).
2. **Check** it:

   ```sh
   npx poki-preflight check <build folder or zip> --format json
   ```

   Exit 0 means no rule failed; 1 means at least one did; 2 means the tool could not run.
3. **Read `data.findings`.** Each has the rule, a message, `evidence` (timeline lines, a selector, a file, or a
   picture) and a `fix`. Fix the game's source, rebuild, check again. Repeat until `data.result` is `pass`.
4. **Read `data.rules` for `not-checked`.** A rule that no run exercised has not passed. Its `note` says what
   scenario would exercise it. Add that scenario to the config (see below) rather than reporting the build clean.
5. **Look at every `review` finding.** Open `evidence.image` and answer `evidence.question` yourself. If the answer
   means the rule is broken, fix it. If it is fine, add the rule to `ignore` in the config with the reason.
6. **Hand over.** When the result is `pass` and nothing important is `not-checked`, go on to Poki's CLI.

Use `--only "<scenario name>"` to re-run one scenario while fixing, and
`npx poki-preflight run --only "<scenario name>"` to print exactly what the game told the SDK.

## The config: `poki-preflight.json`

Without a config, only what loading the game shows is checked. Write one once per game, next to `package.json`.
`npx poki-preflight init` writes a starter.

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

- `ready` gets from the first screen into play. Scenarios start after it unless they say `"from": "menu"`.
- Steps: `click` (a `selector`, or `x`/`y` as fractions of the frame for games drawn on a canvas), `press` (a
  `KeyboardEvent.code` such as `Space`, `Escape`, `KeyW`), `waitForSdk` (an SDK method name), `waitFor` (a selector
  on screen), `waitForBreakEnd`, `waitMs`. Any wait takes `timeoutMs`.
- Wait on what the game tells the SDK, not on time. Read the game's source to find the selectors and keys.
- `expect` names the break the scenario exists to reach. A scenario that expects `rewardedBreak` must end with the
  click on the offer: that click is how the tool knows which button to judge. It is run twice, once with an ad that
  plays and once with none to show.
- Cover every place play stops and resumes: pause, death and respawn, next level, replay. Cover every rewarded offer.
- `seed` sets localStorage before the game starts, for example to skip a tutorial.
- `ignore` takes `{ "rule": "...", "reason": "..." }`. Only for a `review` you have looked at or a rule the user has
  decided does not apply. Never to make a `fail` go away.

`npx poki-preflight rules` lists every rule with its source in Poki's guide and its fix.

## After a clean check: Poki's CLI

Run `npx @poki/cli` first. Its structured help is the reference for every command; do not guess flags.

- **Never run `poki auth login`.** The developer does that once, themselves, in their own terminal. If a command
  says it needs a login, ask them.
- **Inspector needs no login**, but it publishes the build at a link anyone with the URL can open. Ask the
  developer before running it:

  ```sh
  npx @poki/cli inspector upload --build-dir <build folder> --format json
  ```

  Give them `data.inspector_url`. Inspector is where a person confirms what a local check cannot: real ads, a real
  phone.
- **Anything that changes the game on Poki** (uploading a version, activating one, requesting a playtest or a
  review) needs the developer's go-ahead each time. Use `--dry-run` first where the command has it.
- **Reading is free**: versions, playtest recordings, game events, errors. Use them to decide what to fix next,
  then come back to step 1.

## What a clean check does not show

Say this when reporting a pass. The stand-in SDK shows no real ads, so ad delivery and revenue are untested.
Emulated sizes are not a physical phone. Whether the game is fun, loads fast on a slow connection, or reads well
in every language is not judged. Poki's QA makes the final call.
