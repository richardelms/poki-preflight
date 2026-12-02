/*
 * A small game that follows Poki's rules, with switches (window.FAULTS) that each break one of them.
 * It exists so every rule of poki-preflight can be shown failing and passing against a real page.
 */
(() => {
  const fault = (name) => window.FAULTS.includes(name)
  const $ = (id) => document.getElementById(id)
  const sdk = window.PokiSDK

  // ---------------------------------------------------------------- saved coins

  let coins = 0
  if (fault('storage-crash')) {
    coins = Number(localStorage.getItem('sample-coins') || 0)
  } else {
    try { coins = Number(localStorage.getItem('sample-coins') || 0) } catch { /* play without saves */ }
  }
  const save = () => { try { localStorage.setItem('sample-coins', String(coins)) } catch { /* play without saves */ } }
  const showCoins = () => { $('coins').textContent = `Coins: ${coins}` }

  // ---------------------------------------------------------------- sound

  let audio = null
  let gain = null
  const startSound = () => {
    if (!audio) {
      audio = new AudioContext()
      gain = audio.createGain()
      gain.gain.value = 0.05
      gain.connect(audio.destination)
      const tone = audio.createOscillator()
      tone.frequency.value = 220
      tone.connect(gain)
      tone.start()
    }
    audio.resume()
    gain.gain.value = 0.05
  }
  const mute = () => { if (gain && !fault('sound-during-ad')) gain.gain.value = 0 }
  const unmute = () => { if (gain) gain.gain.value = 0.05 }

  // ---------------------------------------------------------------- play state, told to the SDK only when it changes

  let playing = false
  let held = false
  const setPlaying = (next) => {
    if (next === playing && !fault('double-start')) return
    playing = next
    if (next) sdk.gameplayStart()
    else sdk.gameplayStop()
  }

  const commercial = async () => {
    held = true
    mute()
    if (fault('start-during-ad')) setTimeout(() => sdk.gameplayStart(), 300)
    try { await sdk.commercialBreak() } catch { /* carry on without an ad */ }
    unmute()
    held = false
  }

  // ---------------------------------------------------------------- screens

  const play = () => {
    $('menu').hidden = true
    startSound()
    setPlaying(true)
    if (fault('double-start')) sdk.gameplayStart()
  }

  const pause = () => {
    if (!playing || held) return
    if (!fault('no-stop-before-break')) setPlaying(false)
    $('paused').hidden = false
  }

  const resume = async () => {
    if (held) return
    $('paused').hidden = true
    if (fault('no-stop-before-break')) { await commercial(); return }
    if (!fault('no-break-on-unpause')) await commercial()
    setPlaying(true)
  }

  const watch = async () => {
    if (held) return
    held = true
    mute()
    let rewarded = false
    try { rewarded = await sdk.rewardedBreak() === true } catch { /* no reward */ }
    unmute()
    held = false
    if (rewarded) { coins += 50; save(); showCoins() } else if (fault('no-ad-message')) $('note').textContent = 'No ad available right now'
  }

  // ---------------------------------------------------------------- drawing

  const stage = $('stage')
  const pen = stage.getContext('2d')
  let x = 0
  const frame = () => {
    if (playing && !held) x = (x + 2) % stage.width
    pen.fillStyle = '#1d1d2b'
    pen.fillRect(0, 0, stage.width, stage.height)
    pen.fillStyle = '#ffd43b'
    pen.fillRect(x, stage.height / 2 - 10, 20, 20)
    if (fault('throws') && playing) throw new Error('sample: the frame loop broke')
    requestAnimationFrame(frame)
  }

  // ---------------------------------------------------------------- start

  if (fault('fixed-size')) {
    Object.assign(stage.style, { position: 'static', width: '1280px', height: '720px' })
    document.documentElement.style.overflow = document.body.style.overflow = 'auto'
  }
  if (fault('green-reward')) $('watch').classList.add('green')
  if (fault('no-icon')) $('watchicon').remove()
  if (fault('pulsing-button')) $('watch').classList.add('pulse')
  // Done right, the policy opens through the SDK. The two link faults swap the button for a plain link.
  if (fault('package-link') || fault('plain-external-link')) {
    const link = Object.assign(document.createElement('a'), { id: 'privacy', textContent: 'Privacy policy', target: '_blank' })
    link.setAttribute('href', fault('package-link') ? './privacy.html' : 'https://example.com/privacy')
    $('privacy').replaceWith(link)
  } else {
    $('privacy').addEventListener('click', () => sdk.openExternalLink('https://example.com/privacy'))
  }
  if (fault('external-font')) document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Inter' }))

  $('play').addEventListener('click', play)
  $('resume').addEventListener('click', resume)
  $('watch').addEventListener('click', watch)
  window.addEventListener('keydown', (event) => {
    if (['ArrowUp', 'ArrowDown', ' '].includes(event.key)) event.preventDefault()
    if (event.key === 'Escape') { if ($('paused').hidden) pause(); else resume() }
  })

  showCoins()
  const ready = () => {
    sdk.gameLoadingFinished()
    if (fault('loading-finished-twice')) sdk.gameLoadingFinished()
    sdk.measure('game', 'menu', fault('bad-measure') ? 'visible/now' : 'visible')
    if (fault('start-on-load')) setPlaying(true)
    requestAnimationFrame(frame)
  }
  sdk.init().then(ready, ready)
})()
