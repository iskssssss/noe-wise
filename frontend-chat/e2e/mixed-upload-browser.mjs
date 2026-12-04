/* global process */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const f = JSON.parse(process.env.UPLOAD_FIXTURE)
const { chromium, expect } = createRequire(
  new URL('../../frontend-admin/package.json', import.meta.url)
)('@playwright/test')
const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 0,
    proxy: {
      '/api': {
        target: f.backend,
        changeOrigin: true,
        configure(server) {
          server.on('proxyReq', (request) => request.setHeader('Origin', 'http://localhost:3200'))
        }
      }
    }
  }
})
let browser
const errors = [],
  uploads = [],
  chats = []
try {
  await vite.listen()
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript(
    (input) => {
      localStorage.setItem(
        `skillforge.chat.profile:${input.origin}:${input.channel}`,
        JSON.stringify({ client_ref: input.clientRef, identity_token: input.identity })
      )
      sessionStorage.setItem(
        'skillforge.chat.connection',
        JSON.stringify({
          address: input.origin,
          mode: 'token',
          token: input.token,
          name: '上传验收'
        })
      )
      sessionStorage.setItem(
        'skillforge.chat.selection',
        JSON.stringify({
          clientRef: input.clientRef,
          target: `agent:${input.agent}`,
          session: input.session
        })
      )
    },
    { ...f, origin }
  )
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/upload')) uploads.push(path)
    if (path === '/api/v1/chat' && request.method() === 'POST') chats.push(path)
  })
  await page.goto(origin)
  const input = page.getByLabel('选择文件')
  await expect(input).toBeEnabled()
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  await input.setInputFiles([
    { name: 'valid.png', mimeType: 'image/png', buffer: png },
    { name: 'invalid.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('bad') }
  ])
  await expect(page.getByText(/附件 invalid.exe 的类型或大小不符合限制/)).toBeVisible()
  assert.equal(uploads.length, 0)
  const attachment = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/attachments/upload')
  )
  const media = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/media/upload')
  )
  await input.setInputFiles([
    { name: 'valid.txt', mimeType: 'text/plain', buffer: Buffer.from('upload evidence') },
    { name: 'valid.png', mimeType: 'image/png', buffer: png }
  ])
  assert.equal((await attachment).status(), 200)
  assert.equal((await media).status(), 200)
  await expect(page.getByRole('button', { name: '预览 valid.txt' })).toBeVisible()
  await page.getByRole('button', { name: '预览 valid.txt' }).click()
  await expect(page.getByText('upload evidence', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '关闭', exact: true }).click()

  let storedAttachment
  await page.route('**/chat/sessions/attachments/upload', async (route) => {
    const response = await route.fetch()
    assert.equal(response.status(), 200)
    storedAttachment = (await response.json()).data
    await route.abort()
  })
  await input.setInputFiles({
    name: 'recovered.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('recovered attachment evidence')
  })
  await expect(page.getByRole('button', { name: '核对附件' })).toBeEnabled()
  const uploadStatus = page.getByRole('status').filter({ hasText: 'recovered.txt' })
  await expect(uploadStatus).toContainText(storedAttachment.id)
  await page.reload()
  await expect(input).toBeEnabled()
  const lookup = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/chat/sessions/attachments') &&
      response.request().method() === 'GET'
  )
  await page.getByRole('button', { name: '核对附件' }).click()
  const result = await lookup
  assert.equal(result.status(), 200)
  assert.equal(new URL(result.url()).searchParams.get('session_id'), f.session)
  const confirmedAttachment = (await result.json()).data.find(
    (item) => item.id === storedAttachment.id
  )
  assert.deepEqual(confirmedAttachment, storedAttachment)
  await page.getByRole('button', { name: '预览 recovered.txt' }).click()
  const preview = page.getByRole('dialog', { name: 'recovered.txt' })
  await expect(preview).toBeVisible()
  if (process.env.E2E_ATTACHMENT_PREVIEW_SCREENSHOT)
    await page.screenshot({
      path: process.env.E2E_ATTACHMENT_PREVIEW_SCREENSHOT,
      animations: 'disabled'
    })
  await expect(preview.getByRole('status')).toHaveText(
    '原文件在当前页面不可预览；已确认的附件仍可随消息发送。'
  )
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByRole('button', { name: '预览 recovered.txt' })).toBeVisible()
  await expect(page.getByRole('button', { name: '发送消息' })).toBeEnabled()
  process.stdout.write(
    `${JSON.stringify({ session: f.session, recovered: confirmedAttachment, uploads, chats })}\n`
  )
  assert.equal(uploads.length, 3)
  assert.deepEqual(chats, [])
  assert.deepEqual(errors, [])
  process.stdout.write(
    'PASS: mixed upload validated; original attachment recovered without reupload; chat submissions=0\n'
  )
} finally {
  if (browser) await browser.close()
  await vite.close()
}
