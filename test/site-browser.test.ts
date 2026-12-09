/** Acceptance test for the sibling demonstration site, when present. */
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Browser } from '../src/browser/chrome.js'
import { serveBuild } from '../src/serve.js'
import { sleep } from '../src/browser/session.js'
const site = new URL('../../site/', import.meta.url).pathname
it.skipIf(!existsSync(site))('renders each tool, loads evidence and rejects incompatible imports', async () => {
  const server = await serveBuild(site)
  const browser = await Browser.launch()
  const errors: string[] = []
  const tab = await browser.tab((method, params) => { if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.text) })
  const js = async (expression: string): Promise<any> => (await tab.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
  try {
    const downloadPath = new URL('../.poki-preflight/part2/downloads/', import.meta.url).pathname
    mkdirSync(downloadPath, { recursive: true })
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, browserContextId: tab.contextId })
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await tab.send('Page.enable'); await tab.send('Runtime.enable')
    mkdirSync('.poki-preflight/part2', { recursive: true })
    for (const width of [1200, 390]) {
      await tab.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 })
      for (const route of ['performance', 'multiplayer-economics', 'first-play']) {
        await tab.send('Page.navigate', { url: server.origin + server.base + route + '/' })
        for (let n = 0; n < 100; n++) { if (await js("!!document.getElementById('example')?.onclick")) break; await sleep(50) }
        expect(await js("!!document.getElementById('example')?.onclick")).toBe(true)
        await js("document.getElementById('example').click()")
        for (let n = 0; n < 100; n++) { if (await js("document.getElementById('raw').textContent.includes('schemaVersion')")) break; await sleep(50) }
        expect(await js("document.getElementById('raw').textContent.includes('schemaVersion')")).toBe(true)
        expect(await js('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
        if (route === 'performance') expect(await js("document.getElementById('toggle').textContent")).toBe('Play animation')
        const tool = await js('document.body.dataset.tool')
        const downloaded = downloadPath + tool + '-report.json'
        rmSync(downloaded, { force: true })
        await js("document.getElementById('download').click()")
        for (let n = 0; n < 100 && !existsSync(downloaded); n++) await sleep(50)
        expect(JSON.parse(readFileSync(downloaded, 'utf8')).tool).toBe(tool)
        await js("document.getElementById('example').click()")
        for (let n = 0; n < 100; n++) { if (await js("document.getElementById('report').textContent.includes('Change')")) break; await sleep(50) }
        expect(await js("document.getElementById('report').textContent.includes('Change')")).toBe(true)
        await js("const input=document.getElementById('file');const dt=new DataTransfer();dt.items.add(new File(['{\"schemaVersion\":99}'],'bad.json',{type:'application/json'}));input.files=dt.files;input.dispatchEvent(new Event('change'))")
        await sleep(100)
        expect(await js("document.getElementById('status').textContent")).toContain('Expected a version 1')
        const shot = await tab.send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(`.poki-preflight/part2/${route}-${width}.png`, Buffer.from(shot.data, 'base64'))
        await js("document.getElementById('report').scrollIntoView()")
        const reportShot = await tab.send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(`.poki-preflight/part2/${route}-${width}-report.png`, Buffer.from(reportShot.data, 'base64'))
      }
    }
    expect(errors).toEqual([])
  } finally { await browser.close(); await server.close() }
}, 90000)
