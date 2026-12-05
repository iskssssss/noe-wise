/* global process */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const fixture = JSON.parse(process.env.DIRECTORY_FIXTURE)
const require = createRequire(new URL('../../frontend-admin/package.json', import.meta.url))
const { chromium, expect } = require('@playwright/test')
const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 0,
    proxy: {
      '/api': {
        target: fixture.backend,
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
  chats = []
try {
  await vite.listen()
  const address = vite.httpServer.address()
  assert.equal(typeof address, 'object')
  const origin = `http://127.0.0.1:${address.port}`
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
          name: '目录验收'
        })
      )
    },
    { ...fixture, origin }
  )
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/api/v1/chat', async (route) => {
    chats.push(route.request().method())
    await route.abort()
  })
  const listResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/chat/sessions' &&
      response.request().method() === 'GET'
  )
  await page.goto(origin)
  assert.equal((await listResponse).status(), 200)
  await page.getByRole('button', { name: '打开会话导航' }).click()
  const history = page.getByRole('navigation', { name: '历史会话' })
  const session = history.getByRole('button', { name: /预约复查 目录验收问题/ })
  const current = history.locator('[aria-current="true"]')
  await expect(session).toBeVisible()
  await expect(current).toHaveCount(0)
  const search = page.getByRole('textbox', { name: '搜索会话' })
  await search.fill('复查')
  await expect(history.getByRole('button', { name: /预约复查 目录验收问题/ })).toBeVisible()
  await search.fill('不存在的关键词')
  await expect(history).toContainText('没有匹配的会话')
  await search.fill('')
  await session.focus()
  await session.press('Enter')
  await expect(page.getByRole('region', { name: '会话消息' })).toContainText(
    '预约复查 目录验收问题'
  )
  await expect(history).toBeHidden()
  await page.getByRole('button', { name: '打开会话导航' }).click()
  await expect(session).toBeVisible()
  if (process.env.E2E_SESSION_CURRENT_SCREENSHOT)
    await page.screenshot({
      path: process.env.E2E_SESSION_CURRENT_SCREENSHOT,
      animations: 'disabled'
    })
  await expect(current).toHaveCount(1)
  await expect(session).toHaveAttribute('aria-current', 'true')
  const restoredDirectoryReads = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/chat/sessions' && request.method() === 'GET')
      restoredDirectoryReads.push(url.search)
  })
  const restored = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/chat/history' &&
      response.request().method() === 'GET'
  )
  await page.reload()
  const response = await restored
  assert.equal(response.status(), 200)
  assert.equal(new URL(response.url()).searchParams.get('session_id'), fixture.session)
  await page.getByRole('button', { name: '打开会话导航' }).click()
  await expect(current).toHaveCount(1)
  await expect(session).toHaveAttribute('aria-current', 'true')
  await search.fill('不存在的关键词')
  await expect(current).toHaveCount(0)
  await search.fill('')
  await expect(session).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('region', { name: '会话消息' })).toContainText(
    '预约复查 目录验收问题'
  )
  const restoredHistory = (await response.json()).data
  assert.equal(restoredHistory.session_id, fixture.session)
  if (fixture.evidence) {
    await page.screenshot({
      path: join(fixture.evidence, 'restored-directory.png'),
      animations: 'disabled'
    })
    await page.getByRole('button', { name: '收起会话导航' }).click()
    await expect(history).toBeHidden()
    await page.screenshot({
      path: join(fixture.evidence, 'restored-conversation.png'),
      animations: 'disabled'
    })
    await writeFile(
      join(fixture.evidence, 'restored-directory.json'),
      JSON.stringify(
        {
          sessionId: fixture.session,
          history: restoredHistory,
          directoryReads: restoredDirectoryReads,
          chatSubmissions: chats
        },
        null,
        2
      )
    )
  }
  assert.equal(restoredDirectoryReads.length, 1)
  let releaseDirectory
  const holdDirectory = new Promise((resolve) => {
    releaseDirectory = resolve
  })
  await page.route(
    (url) => url.pathname === '/api/v1/chat/sessions',
    async (route) => {
      await holdDirectory
      await route.abort().catch(() => {})
    },
    { times: 1 }
  )
  try {
    await page.reload()
    await page.getByRole('button', { name: '打开会话导航' }).click()
    await expect(history.getByRole('status')).toHaveText('正在读取历史会话…')
    const savedSession = await page.evaluate(
      () => JSON.parse(sessionStorage.getItem('skillforge.chat.selection') ?? 'null')?.session
    )
    if (fixture.evidence)
      await page.screenshot({
        path: join(fixture.evidence, 'interrupted-directory.png'),
        animations: 'disabled'
      })
    await page.getByRole('button', { name: '收起会话导航' }).click()
    await expect(history).toBeHidden()
    const timeline = page.getByRole('region', { name: '会话消息' })
    const waiting = {
      loading: await timeline.getByText('正在读取会话…', { exact: true }).count(),
      announcement: await timeline.getByRole('status').filter({ hasText: '正在读取会话' }).count(),
      welcome: await timeline.getByRole('heading', { name: '今天想完成什么？' }).count(),
      planning: await timeline.getByRole('button', { name: '先制定计划' }).count()
    }
    if (fixture.evidence)
      await page.screenshot({
        path: join(fixture.evidence, 'interrupted-timeline.png'),
        animations: 'disabled'
      })

    let historyAfterInterruption
    page.on('response', (item) => {
      if (new URL(item.url()).pathname === '/api/v1/chat/history') historyAfterInterruption = item
    })
    await page.reload()
    releaseDirectory()
    await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeEnabled()
    const resumedHistory = historyAfterInterruption
      ? (await historyAfterInterruption.json()).data
      : null
    if (fixture.evidence) {
      await page.screenshot({
        path: join(fixture.evidence, 'reloaded-after-interruption.png'),
        animations: 'disabled'
      })
      await writeFile(
        join(fixture.evidence, 'interrupted-restore.json'),
        JSON.stringify({ savedSession, waiting, resumedHistory, chatSubmissions: chats }, null, 2)
      )
    }
    assert.deepEqual(waiting, { loading: 1, announcement: 1, welcome: 0, planning: 0 })
    assert.equal(savedSession, fixture.session)
    assert.equal(resumedHistory?.session_id, fixture.session)
    await expect(page.getByRole('region', { name: '会话消息' })).toContainText(
      '预约复查 目录验收问题'
    )
  } finally {
    releaseDirectory()
  }
  assert.deepEqual(chats, [])
  assert.deepEqual(errors, [])
  process.stdout.write(
    'PASS: real channel, session list, title, search, and reload; chat submissions=0\n'
  )
} finally {
  if (browser) await browser.close()
  await vite.close()
}
