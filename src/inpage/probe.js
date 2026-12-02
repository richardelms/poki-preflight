/*
 * The probe: runs in the page before any of the game's own scripts.
 *
 * It records what a rule needs to see and the game does not report by itself: real input (and what was under it),
 * whether sound is coming out, and what is on screen. It changes nothing the game can observe, except in the one
 * mode that is the point of the run (storage that throws).
 *
 * Plain JavaScript on purpose: it is injected as text, so it must stand alone.
 */
(() => {
  if (window.__pp) return
  const config = window.__ppConfig || {}
  const pp = window.__pp = { events: [], inBreak: null, lastPointer: null }

  /** Milliseconds since the epoch, so events from the page and from the tool share one clock. */
  const now = () => performance.timeOrigin + performance.now()

  pp.emit = (event, at) => {
    event.t = at === undefined ? now() : at
    pp.events.push(event)
    try { window.__ppEmit(JSON.stringify(event)) } catch { /* no tool listening: the events stay in the page */ }
  }

  // ---------------------------------------------------------------- storage

  if (config.blockStorage) {
    // What a browser with site data blocked does: reading the property itself throws.
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, {
        configurable: true,
        get () { throw new DOMException('The operation is insecure.', 'SecurityError') }
      })
    }
  } else if (config.seed && location.protocol.startsWith('http')) {
    try {
      for (const [key, value] of Object.entries(config.seed)) {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value)
      }
    } catch { /* storage unavailable here */ }
  }

  // ---------------------------------------------------------------- describing elements

  const cssPath = (element) => {
    if (!(element instanceof Element)) return ''
    const parts = []
    for (let node = element; node && node.nodeType === 1 && parts.length < 5; node = node.parentElement) {
      if (node.id) { parts.unshift(`#${CSS.escape(node.id)}`); break }
      let part = node.localName
      const parent = node.parentElement
      if (parent) {
        const same = [...parent.children].filter(child => child.localName === node.localName)
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`
      }
      parts.unshift(part)
    }
    return parts.join(' > ')
  }

  const box = (element) => {
    const r = element.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
  }

  const visible = (element) => {
    if (!(element instanceof Element)) return false
    if (typeof element.checkVisibility === 'function' && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const r = element.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
  }

  /** The control a pointer event was meant for: the nearest button-like thing, else the element itself. */
  const control = (element) => {
    if (!(element instanceof Element)) return null
    return element.closest('button, a, [role="button"], input, label, summary') || element
  }

  const PICTOGRAPH = /\p{Extended_Pictographic}/u

  const describe = (element) => {
    const target = control(element)
    if (!target) return null
    const text = (target.innerText || target.textContent || '').replace(/\s+/g, ' ').trim()
    const style = getComputedStyle(target)
    return {
      selector: cssPath(target),
      tag: target.localName,
      text: text.slice(0, 120),
      rect: box(target),
      // A canvas is the whole game: what was clicked inside it cannot be read from the page.
      canvas: target.localName === 'canvas',
      pictures: target.querySelectorAll('img, svg, picture, i[class], span[class*="icon" i], span[class*="clapper" i]').length,
      pictograph: PICTOGRAPH.test(text),
      backgroundImage: style.backgroundImage !== 'none'
    }
  }

  // ---------------------------------------------------------------- input

  const pointer = (event) => {
    const at = now()
    const described = describe(event.target)
    const x = event.clientX ?? event.touches?.[0]?.clientX ?? null
    const y = event.clientY ?? event.touches?.[0]?.clientY ?? null
    if (event.isTrusted) pp.lastPointer = { at, x, y, element: described }
    pp.emit({ kind: 'input', name: event.type, detail: { trusted: event.isTrusted, x, y, target: described?.selector ?? '' } }, at)
  }
  for (const type of ['pointerdown', 'touchstart', 'click']) window.addEventListener(type, pointer, true)

  window.addEventListener('keydown', (event) => {
    if (event.repeat) return
    const at = now()
    const key = event.code || event.key
    // Read once every handler has had its turn, so a late preventDefault is seen.
    setTimeout(() => {
      pp.emit({ kind: 'input', name: 'keydown', detail: { trusted: event.isTrusted, key, defaultPrevented: event.defaultPrevented } }, at)
    }, 0)
  }, true)

  // ---------------------------------------------------------------- sound

  const contexts = []
  const media = new Set()
  const entryFor = (context) => {
    let entry = contexts.find(item => item.context === context)
    if (!entry && typeof context.createAnalyser === 'function' && !(window.OfflineAudioContext && context instanceof OfflineAudioContext)) {
      entry = { context, analyser: null }
      contexts.push(entry)
    }
    return entry
  }

  if (window.AudioNode) {
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (destination, ...rest) {
      const result = connect.call(this, destination, ...rest)
      try {
        // Whatever feeds the speakers also feeds a listening node, so loudness can be read while Chrome is muted.
        if (destination instanceof AudioDestinationNode) {
          const entry = entryFor(this.context)
          if (entry) {
            if (!entry.analyser) { entry.analyser = entry.context.createAnalyser(); entry.analyser.fftSize = 2048 }
            if (this !== entry.analyser) connect.call(this, entry.analyser)
          }
        }
      } catch { /* never let the tap break the game's sound */ }
      return result
    }
  }
  if (window.HTMLMediaElement) {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function (...args) { media.add(this); return play.apply(this, args) }
  }

  pp.audioSample = () => {
    let rms = 0
    const states = []
    for (const entry of contexts) {
      states.push(entry.context.state)
      if (!entry.analyser || entry.context.state !== 'running') continue
      const samples = new Float32Array(entry.analyser.fftSize)
      entry.analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const sample of samples) sum += sample * sample
      rms = Math.max(rms, Math.sqrt(sum / samples.length))
    }
    const playing = [...media].filter(element => !element.paused && !element.ended && !element.muted && element.volume > 0).length
    return { rms, states, playing }
  }

  let audible = false
  let quiet = 0
  setInterval(() => {
    const sample = pp.audioSample()
    const loud = sample.rms > 0.001 || sample.playing > 0
    if (loud) quiet = 0
    else quiet++
    // On at the first loud reading; off only after three quiet ones, so a gap between notes is not silence.
    if (loud && !audible) { audible = true; pp.emit({ kind: 'audio', name: 'on', detail: { rms: +sample.rms.toFixed(4), playing: sample.playing } }) }
    if (!loud && audible && quiet >= 3) { audible = false; pp.emit({ kind: 'audio', name: 'off', detail: {} }) }
  }, 100)

  // ---------------------------------------------------------------- what is on screen

  /** Every piece of text a player can see now. */
  pp.visibleText = () => {
    const seen = new Set()
    if (!document.body) return []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue.replace(/\s+/g, ' ').trim()
      if (text && node.parentElement && visible(node.parentElement)) seen.add(text)
    }
    return [...seen]
  }

  /** Animations that are running now on something a player can see. */
  pp.animations = () => document.getAnimations()
    .filter(animation => animation.playState === 'running')
    .map(animation => {
      const effect = animation.effect
      const target = effect && effect.target
      const timing = effect && effect.getComputedTiming ? effect.getComputedTiming() : {}
      return {
        name: animation.animationName || animation.transitionProperty || animation.id || 'animation',
        kind: animation.animationName ? 'animation' : animation.transitionProperty ? 'transition' : 'script',
        target: target ? cssPath(target) + (effect.pseudoElement || '') : '',
        rect: target ? box(target) : null,
        visible: target ? visible(target) : false,
        endless: timing.iterations === Infinity,
        durationMs: typeof timing.duration === 'number' ? timing.duration : null
      }
    })
    .filter(animation => animation.visible)

  /** Every link in the page, with whether a player can see it. */
  pp.links = () => [...document.querySelectorAll('a[href]')].map(anchor => ({
    selector: cssPath(anchor),
    href: anchor.getAttribute('href'),
    resolved: anchor.href,
    target: anchor.target,
    text: (anchor.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    visible: visible(anchor),
    rect: box(anchor)
  }))

  /** Whether the page fits its frame, and where the game's canvases are. */
  pp.layout = () => {
    const root = document.documentElement
    return {
      viewport: { width: innerWidth, height: innerHeight },
      scroll: { width: root.scrollWidth, height: root.scrollHeight },
      canvases: [...document.querySelectorAll('canvas')].filter(visible).map(box)
    }
  }

  pp.rectOf = (selector) => {
    const element = document.querySelector(selector)
    if (!element || !visible(element)) return null
    const r = element.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height }
  }

  pp.describe = describe
})()
