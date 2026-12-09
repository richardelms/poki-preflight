import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Browser } from '../src/browser/chrome.js'
import { serveBuild } from '../src/serve.js'
import { sleep } from '../src/browser/session.js'
const site = new URL('../../site/', import.meta.url).pathname
it.skipIf(!existsSync(site))('shows measured performance, filters frames, inspects hitches and preserves valid data on bad imports', async () => {
  const server = await serveBuild(site)
  const browser = await Browser.launch()
  const errors: string[] = []
  const tab = await browser.tab((method, params) => { if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.text) })
  const js = async (expression: string): Promise<any> => (await tab.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
  try {
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await tab.send('Page.enable'); await tab.send('Runtime.enable')
    const output = new URL('../.poki-preflight/dashboard/', import.meta.url).pathname
    mkdirSync(output, { recursive: true })
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: output, browserContextId: tab.contextId })
    for (const width of [1440, 390]) {
      await tab.send('Emulation.setDeviceMetricsOverride', { width, height: 1100, deviceScaleFactor: 1, mobile: width === 390 })
      await tab.send('Page.navigate', { url: server.origin + server.base + 'performance/' })
      for (let i = 0; i < 120; i++) { if (await js("document.getElementById('raw')?.textContent.includes('schemaVersion')")) break; await sleep(50) }
      expect(await js("document.getElementById('fps').textContent")).not.toBe('—')
      expect(await js("document.querySelectorAll('#timeline path').length")).toBe(3)
      expect(await js('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
      await js("document.getElementById('run').value='0';document.getElementById('run').dispatchEvent(new Event('change'))")
      expect(await js("document.querySelectorAll('#timeline path').length")).toBe(1)
      await js("document.querySelector('#hitch-rows button').click()")
      expect(await js("document.getElementById('selection').textContent")).toContain('Run 1')
      await js("document.getElementById('phase').value='ad';document.getElementById('phase').dispatchEvent(new Event('change'))")
      expect(await js("document.getElementById('fps').textContent")).toBe('—')
      expect(await js("document.getElementById('insight-text').textContent")).toContain('No frames')
      await js("document.getElementById('phase').value='gameplay';document.getElementById('phase').dispatchEvent(new Event('change'));document.getElementById('window').value='last';document.getElementById('window').dispatchEvent(new Event('change'))")
      expect(await js("document.getElementById('fps').textContent")).not.toBe('—')
      await js("const input=document.getElementById('file');const dt=new DataTransfer();dt.items.add(new File(['{\"schemaVersion\":99}'],'bad.json',{type:'application/json'}));input.files=dt.files;input.dispatchEvent(new Event('change'))")
      await sleep(100)
      expect(await js("document.getElementById('status').textContent")).toContain('Expected a version 1')
      expect(await js("document.getElementById('fps').textContent")).not.toBe('—')
      await js("(()=>{const input=document.getElementById('file');const dt=new DataTransfer();dt.items.add(new File([document.getElementById('raw').textContent],'valid.json',{type:'application/json'}));input.files=dt.files;input.dispatchEvent(new Event('change'))})()")
      await sleep(100)
      expect(await js("document.getElementById('baseline').hidden")).toBe(false)
      expect(await js("document.getElementById('comparison-context').textContent")).toContain('Matching recorded')
      await js("document.getElementById('example').click()")
      for (let i = 0; i < 100; i++) { if (await js("document.getElementById('run').value==='all'")) break; await sleep(50) }
      const download = output + 'performance-report.json'; rmSync(download, { force: true })
      await js("document.getElementById('download').click()")
      for (let i = 0; i < 100 && !existsSync(download); i++) await sleep(50)
      expect(JSON.parse(readFileSync(download, 'utf8')).tool).toBe('performance')
      await js('document.fonts.ready'); await js('window.scrollTo(0,0)')
      const shot = await tab.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(output + width + '.png', Buffer.from(shot.data, 'base64'))
      await js("document.getElementById('hitches').scrollIntoView()")
      const detail = await tab.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(output + width + '-detail.png', Buffer.from(detail.data, 'base64'))
    }
    expect(errors).toEqual([])
  } finally { await browser.close(); await server.close() }
}, 90000)
