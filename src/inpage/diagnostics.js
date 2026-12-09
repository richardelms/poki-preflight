(() => {
  const data = window.__pfDiagnostics = { frames: [], tasks: [], hidden: [], supported: PerformanceObserver.supportedEntryTypes.includes('longtask'), truncated: false }
  let previous
  const push = (list, value) => { if (list.length < 50000) list.push(value); else data.truncated = true }
  function frame (t) { if (!document.hidden && previous !== undefined) push(data.frames, { at: t, ms: t - previous }); previous = document.hidden ? undefined : t; requestAnimationFrame(frame) }
  document.addEventListener('visibilitychange', () => { previous = undefined; push(data.hidden, { at: performance.now(), hidden: document.hidden }) })
  if (data.supported) new PerformanceObserver(list => list.getEntries().forEach(e => push(data.tasks, { at: e.startTime, ms: e.duration }))).observe({ type: 'longtask', buffered: true })
  window.preflightMark = name => { if (['menu', 'play', 'playing'].includes(name)) performance.mark('preflight:' + name) }
  requestAnimationFrame(frame)
})()
