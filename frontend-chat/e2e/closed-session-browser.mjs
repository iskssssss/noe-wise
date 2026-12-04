/* global process */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const f = JSON.parse(process.env.CLOSED_FIXTURE)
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
let browser, context, page
const errors = [],
  chats = [],
  snapshots = [],
  detailReads = []
try {
  await vite.listen()
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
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
  page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/v1/chat' && request.method() === 'POST') chats.push(path)
    if (path === '/api/v1/chat/sessions/detail') detailReads.push(path)
  })
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname === '/api/v1/chat/history' && response.ok())
      snapshots.push(await response.json())
  })
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
  const initial = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/chat/history'
  )
  await page.goto(origin)
  const initialResponse = await initial

  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await expect(input).toBeEnabled()
  if (f.empty) {
    const freshHeading = page.getByRole('heading', { name: '今天想完成什么？' })
    await expect(freshHeading).toBeVisible()
    assert.equal(initialResponse.status(), 200)
    const openHistory = (await initialResponse.json()).data
    assert.equal(openHistory.session_id, f.session)
    assert.equal(openHistory.closed, false)
    assert.deepEqual(openHistory.messages, [])

    const closeResponse = await page.request.post(origin + '/api/v1/chat/sessions/close', {
      headers: { Authorization: `Bearer ${f.adminToken}` },
      data: { session_id: f.session, payload: { reason: '真实关闭空会话验收' } }
    })
    assert.equal(closeResponse.status(), 200)
    const closed = (await closeResponse.json()).data
    assert.equal(closed.status, 'closed')
    const historyReady = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/chat/history'
    )
    await page.reload()
    const historyResponse = await historyReady
    assert.equal(historyResponse.status(), 200)
    const closedHistory = (await historyResponse.json()).data
    assert.equal(closedHistory.session_id, f.session)
    assert.equal(closedHistory.closed, true)
    assert.deepEqual(closedHistory.messages, [])
    await expect(input).toBeDisabled()
    await expect(page.getByLabel('选择文件')).toBeDisabled()
    await expect(page.getByText(/会话已关闭/).first()).toBeVisible()
    await page.screenshot({ path: join(f.evidence, 'empty-closed-restored.png'), fullPage: true })
    await writeFile(
      join(f.evidence, 'empty-history.json'),
      JSON.stringify({ openHistory, closedHistory, closed, submissions: chats.length }, null, 2)
    )
    await expect(freshHeading).toHaveCount(0)
    await expect(page.getByRole('button', { name: '先制定计划' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '这段会话没有消息' })).toBeVisible()
    await page.getByRole('button', { name: '新建会话', exact: true }).click()
    await expect(input).toBeEnabled()
    await expect(freshHeading).toBeVisible()
    assert.deepEqual(chats, [])
    assert.deepEqual(errors, [])
    await writeFile(join(f.evidence, 'receipt.json'), JSON.stringify({ sessionId: f.session }))
  } else if (f.toolClock) {
    const reply = f.toolExpression ? '已读取工具结果。' : '已读取时钟结果。'
    await input.fill(f.toolExpression ? '请计算 1/0 并报告结果。' : '请查询当前时间并报告。')
    const accepted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/chat' &&
        response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    const response = await accepted
    assert.equal(response.status(), 202)
    const receipt = (await response.json()).data
    await expect(page.getByText(reply, { exact: true })).toBeVisible({
      timeout: 40000
    })
    const toggle = page.locator('.process-toggle').first()
    await expect(toggle).toBeVisible()
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    const trace = page.locator('[data-process-trace-toggle]').first()
    if (await trace.isVisible()) {
      if ((await trace.getAttribute('aria-pressed')) !== 'true') await trace.click()
    }
    const tool = page.locator('.process-step').filter({ hasText: '工具调用' })
    await expect(tool).toHaveCount(1)
    const expected = f.toolClock === 'baseline' ? 'succeeded' : 'failed'
    await expect(tool).toHaveAttribute('data-process-state', expected)
    await expect(tool.locator('.step-state')).toHaveText(
      f.toolClock === 'baseline' ? '已完成' : '失败'
    )
    assert.equal(chats.length, 1)
    assert.deepEqual(errors, [])
    const visible = await page.locator('body').innerText()
    await page.screenshot({ path: join(f.evidence, 'clock-process.png'), fullPage: true })
    const historyReady = page.waitForResponse(
      (item) =>
        new URL(item.url()).pathname === '/api/v1/chat/history' && item.request().method() === 'GET'
    )
    await page.reload()
    const historyResponse = await historyReady
    assert.equal(historyResponse.status(), 200)
    const history = (await historyResponse.json()).data
    assert.equal(history.session_id, f.session)
    const persistedTool = history.processes.filter(
      (item) => item.type === 'tool' && item.run_id === receipt.execution_id
    )
    assert.equal(persistedTool.length, 1)
    assert.equal(persistedTool[0].status, expected)
    await expect(page.getByText(reply, { exact: true })).toBeVisible()
    const restoredToggle = page.locator('.process-toggle').first()
    await expect(restoredToggle).toBeVisible()
    if ((await restoredToggle.getAttribute('aria-expanded')) !== 'true')
      await restoredToggle.click()
    const restoredTrace = page.locator('[data-process-trace-toggle]').first()
    if (await restoredTrace.isVisible()) {
      if ((await restoredTrace.getAttribute('aria-pressed')) !== 'true') await restoredTrace.click()
    }
    const restoredTool = page.locator('.process-step').filter({ hasText: '工具调用' })
    await expect(restoredTool).toHaveCount(1)
    await expect(restoredTool).toHaveAttribute('data-process-state', expected)
    await expect(restoredTool.locator('.step-state')).toHaveText(
      f.toolClock === 'baseline' ? '已完成' : '失败'
    )
    assert.equal(chats.length, 1)
    await page.screenshot({ path: join(f.evidence, 'clock-process-restored.png'), fullPage: true })
    await writeFile(
      join(f.evidence, 'receipt.json'),
      JSON.stringify(
        {
          runId: receipt.execution_id,
          sessionId: f.session,
          submissions: chats.length,
          mode: f.toolClock,
          toolState: await restoredTool.getAttribute('data-process-state'),
          historyTool: persistedTool[0],
          restoredVisible: await page.locator('body').innerText(),
          visible
        },
        null,
        2
      )
    )
  } else if (f.previewStream) {
    await input.fill('公开安全正文预览应在模型完成前可见')
    const accepted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/chat' &&
        response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    const acceptedResponse = await accepted
    assert.equal(acceptedResponse.status(), 202)
    const receipt = (await acceptedResponse.json()).data
    const preview = await page.evaluate(async (input) => {
      const controller = new AbortController(),
        timeout = setTimeout(() => controller.abort(), 30000)
      const response = await fetch(
        '/api/v1/chat/events?session_id=' + encodeURIComponent(input.session),
        {
          headers: {
            'X-Channel-Token': input.token,
            'X-Chat-User-Token': input.identity,
            Accept: 'text/event-stream'
          },
          signal: controller.signal
        }
      )
      const reader = response.body.getReader(),
        decoder = new TextDecoder()
      let raw = ''
      try {
        while (true) {
          const chunk = await reader.read()
          raw += decoder.decode(chunk.value, { stream: !chunk.done })
          for (const block of raw.replace(/\r/g, '').split('\n\n').slice(0, -1)) {
            if (
              !block
                .split('\n')
                .some(
                  (line) => line.startsWith('event:') && line.slice(6).trim() === 'message.preview'
                )
            )
              continue
            const data = block
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trim())
              .join('\n')
            if (!data) continue
            const event = JSON.parse(data)
            if (event.state === 'streaming' && event.content)
              return { status: response.status, event, raw }
          }
          if (chunk.done) throw new Error('preview_missing_before_stream_end')
        }
      } finally {
        clearTimeout(timeout)
        await reader.cancel()
        controller.abort()
      }
    }, f)
    assert.equal(preview.status, 200)
    assert.equal(preview.event.run_id, receipt.execution_id)
    assert.equal(preview.event.authoritative, false)
    assert.ok(preview.event.content.includes('FIRST_STREAM_VISIBLE'))
    const status = await page.request.get(
      origin +
        '/api/v1/chat/runs/status?session_id=' +
        encodeURIComponent(f.session) +
        '&run_id=' +
        encodeURIComponent(receipt.execution_id),
      { headers: { Authorization: `Bearer ${f.adminToken}` } }
    )
    assert.equal(status.status(), 200)
    const runStatus = await status.json()
    assert.equal(runStatus.data.status, 'running')
    if (f.previewStream === 'baseline')
      await expect(page.getByText(/FIRST_STREAM_VISIBLE/)).toHaveCount(0)
    else {
      const previewCard = page.locator(
        `article.preview-message[data-preview-run="${receipt.execution_id}"][data-authoritative="false"]`
      )
      await expect(previewCard).toHaveCount(1)
      await expect(previewCard.getByText('生成中预览 · 非最终答复', { exact: true })).toBeVisible()
      await expect(previewCard.locator('p.preview-content')).toContainText('FIRST_STREAM_VISIBLE')
      await expect(previewCard.locator('button, a')).toHaveCount(0)
    }
    const visibleBeforeFinal = await page.locator('body').innerText()
    assert.ok(!visibleBeforeFinal.includes('fixture-reasoning-'))
    await page.screenshot({ path: join(f.evidence, 'preview-before-final.png'), fullPage: true })
    await writeFile(
      join(f.evidence, 'preview-before-final.json'),
      JSON.stringify({ preview, runStatus, visibleBeforeFinal }, null, 2)
    )
    await writeFile(join(f.evidence, 'release-model'), 'release')
    await expect(page.getByText(/STREAM_FINISHED/)).toBeVisible({ timeout: 40000 })
    await expect(page.locator('article.preview-message')).toHaveCount(0)
    await expect(
      page.locator('.message.assistant').filter({ hasText: 'STREAM_FINISHED' })
    ).toHaveCount(1)
    await expect(page.getByText(/FIRST_STREAM_VISIBLE/)).toHaveCount(1)
    await expect(page.getByRole('button', { name: '停止运行', exact: true })).toHaveCount(0)
    assert.ok(!(await page.locator('body').innerText()).includes('fixture-reasoning-'))
    assert.equal(chats.length, 1)
    await writeFile(
      join(f.evidence, 'receipt.json'),
      JSON.stringify(
        {
          runId: receipt.execution_id,
          submissions: chats.length,
          preview,
          runStatus,
          visibleBeforeFinal,
          visibleAfterFinal: await page.locator('body').innerText()
        },
        null,
        2
      )
    )
  } else if (f.cursorRecovery) {
    await input.fill('真实运行游标恢复失败后自动观察验收')
    const accepted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/chat' &&
        response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    const receipt = (await (await accepted).json()).data
    await expect(page.getByRole('button', { name: '停止运行', exact: true })).toBeVisible()
    let expired = false,
      failedHistory = false,
      eventRequests = 0,
      recoveryHistoryRequests = 0
    await page.route('**/api/v1/chat/events?**', async (route) => {
      eventRequests++
      if (!expired) {
        expired = true
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 'EVENT_CURSOR_EXPIRED',
            message: '隔离游标已过期',
            data: null,
            trace_id: 'cursor-recovery-control'
          })
        })
      }
      return route.continue()
    })
    await page.route('**/api/v1/chat/history?**', async (route) => {
      if (expired) {
        recoveryHistoryRequests++
        if (!failedHistory) {
          failedHistory = true
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              code: 'SERVICE_UNAVAILABLE',
              message: '隔离历史读取暂不可用',
              data: null,
              trace_id: 'cursor-recovery-control'
            })
          })
        }
      }
      return route.continue()
    })
    const reconnect = async () => {
      await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
      await page.getByRole('button', { name: '重新连接', exact: true }).click()
    }
    await reconnect()
    await expect.poll(() => failedHistory).toBe(true)
    await writeFile(join(f.evidence, 'release-model'), 'release')
    let terminalRun
    const runStatusReads = []
    await expect
      .poll(
        async () => {
          const response = await page.request.get(
            origin +
              `/api/v1/chat/runs/status?session_id=${encodeURIComponent(f.session)}&run_id=${encodeURIComponent(receipt.execution_id)}`,
            { headers: { 'X-Channel-Token': f.token, 'X-Chat-User-Token': f.identity } }
          )
          assert.equal(response.status(), 200)
          terminalRun = await response.json()
          runStatusReads.push({ at: Date.now(), body: terminalRun })
          return String(terminalRun.data.status).toLowerCase()
        },
        { timeout: 20000 }
      )
      .toBe('completed')
    await writeFile(
      join(f.evidence, 'cursor-recovery-terminal-run.json'),
      JSON.stringify({ terminalRun, runStatusReads }, null, 2)
    )
    const final = page.getByText(/STREAM_FINISHED/).first()
    let automaticallyRecovered = true
    try {
      await expect(final).toBeVisible({ timeout: 8000 })
    } catch {
      automaticallyRecovered = false
    }
    const beforeManual = {
      eventRequests,
      recoveryHistoryRequests,
      automaticallyRecovered,
      visible: await page.locator('body').innerText()
    }
    await page.screenshot({
      path: join(f.evidence, 'cursor-recovery-before-manual.png'),
      fullPage: true
    })
    if (f.cursorRecovery === 'control') {
      assert.equal(automaticallyRecovered, false)
      assert.equal(eventRequests, 1)
      await reconnect()
      await expect(final).toBeVisible({ timeout: 60000 })
    } else {
      assert.equal(automaticallyRecovered, true)
      assert.ok(eventRequests >= 2)
      assert.ok(recoveryHistoryRequests >= 2)
    }
    assert.equal(chats.length, 1)
    await writeFile(
      join(f.evidence, 'receipt.json'),
      JSON.stringify(
        {
          runId: receipt.execution_id,
          sessionId: f.session,
          beforeManual,
          eventRequests,
          recoveryHistoryRequests,
          terminalRun,
          runStatusReads,
          submissions: chats.length,
          errors
        },
        null,
        2
      )
    )
    process.stdout.write('PASS: real runtime cursor recovery and observation outcome recorded\n')
  } else if (f.unknownSteering) {
    await input.fill('运行中补充未知回执导航核验')
    const accepted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/chat' &&
        response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    const receipt = (await (await accepted).json()).data
    await expect(page.getByRole('button', { name: '补充本轮', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '补充本轮', exact: true }).click()
    await page
      .getByRole('textbox', { name: '消息', exact: true })
      .fill('SUPPLEMENT_UNKNOWN_ORIGINAL')
    let originalCommand, acceptedCommand, rejectedRetry
    let steeringPosts = 0
    let blockedSteeringReads = 0
    let heldRead = true
    let complete
    const acceptedSteer = new Promise((resolve) => {
      complete = resolve
    })
    await page.route('**/api/v1/chat/runs/steer**', async (route) => {
      if (route.request().method() === 'GET') {
        if (heldRead) {
          blockedSteeringReads++
          return route.abort()
        }
        return route.continue()
      }
      steeringPosts++
      const command = route.request().postDataJSON()
      if (originalCommand) assert.deepEqual(command, originalCommand)
      originalCommand = command
      if (f.steeringRejected && steeringPosts === 1) {
        complete()
        await route.abort()
        return
      }
      const response = await route.fetch()
      if (f.steeringRejected) {
        rejectedRetry = { status: response.status(), body: await response.json() }
        await route.fulfill({ response })
        return
      }
      assert.equal(response.status(), 200)
      acceptedCommand = await response.json()
      complete()
      await route.abort()
    })
    await page.getByRole('button', { name: '发送本轮补充', exact: true }).click()
    await acceptedSteer
    await expect(page.getByRole('button', { name: '重试原补充', exact: true })).toBeVisible()
    await expect.poll(() => blockedSteeringReads).toBeGreaterThan(0)
    const unknownVisible = await page.locator('body').innerText()
    await writeFile(
      join(f.evidence, 'steering-accepted.json'),
      JSON.stringify(
        { runId: receipt.execution_id, originalCommand, acceptedCommand, unknownVisible },
        null,
        2
      )
    )
    const newConversation = page.getByRole('button', { name: '新建会话', exact: true })
    const navigationEnabled = await newConversation.isEnabled()
    await page.screenshot({
      path: join(f.evidence, 'unknown-steering-before-navigation.png'),
      fullPage: true
    })
    let discardPrompt, afterNavigation, afterReturn
    let recoveredSteering
    if (f.steeringRejected) {
      await expect(newConversation).toBeDisabled()
      heldRead = false
      const observed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/chat/runs/steering' &&
          response.status() === 200
      )
      await page.getByRole('button', { name: '查询状态', exact: true }).click()
      recoveredSteering = await (await observed).json()
      assert.equal(recoveredSteering.data.items.length, 0)
      await expect(page.getByRole('button', { name: '重试原补充', exact: true })).toBeVisible()
      if (f.rejectedCandidate) heldRead = true
      await writeFile(join(f.evidence, 'release-model'), 'release')
      await expect(page.getByText(/STREAM_FINISHED/).first()).toBeVisible({ timeout: 60000 })
      if (f.rejectedCandidate) {
        heldRead = false
        const terminalRead = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/v1/chat/runs/steering' &&
            response.status() === 200
        )
        await page.getByRole('button', { name: '查询状态', exact: true }).click()
        const terminal = (await (await terminalRead).json()).data
        assert.equal(terminal.accepting, false)
        assert.equal(terminal.items.length, 0)
        await expect(page.getByRole('button', { name: '重试原补充', exact: true })).toHaveCount(0)
        await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveValue(
          originalCommand.text
        )
        await expect(page.getByText(/未受理/).first()).toBeVisible()
        await expect(newConversation).toBeEnabled()
        await page.getByRole('button', { name: '打开会话导航', exact: true }).click()
        for (const button of await page
          .getByRole('navigation', { name: '历史会话', exact: true })
          .getByRole('button')
          .all())
          await expect(button).toBeEnabled()
        await page.getByRole('button', { name: '收起会话导航', exact: true }).click()
      } else {
        const retried = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/v1/chat/runs/steer' &&
            response.request().method() === 'POST'
        )
        await page.getByRole('button', { name: '重试原补充', exact: true }).click()
        assert.ok((await retried).status() >= 400)
        await expect(page.getByRole('button', { name: '重试原补充', exact: true })).toBeVisible()
        await expect(newConversation).toBeDisabled()
      }
      afterReturn = await page.locator('body').innerText()
      await page.screenshot({
        path: join(f.evidence, 'unaccepted-steering-terminal-lock.png'),
        fullPage: true
      })
    } else if (f.steeringCandidate) {
      await expect(newConversation).toBeDisabled()
      await page.getByRole('button', { name: '打开会话导航', exact: true }).click()
      const history = page.getByRole('navigation', { name: '历史会话', exact: true })
      await expect(history.getByRole('button')).not.toHaveCount(0)
      for (const button of await history.getByRole('button').all())
        await expect(button).toBeDisabled()
      await page.getByRole('button', { name: '收起会话导航', exact: true }).click()
      const observed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/chat/runs/steering' &&
          response.status() === 200
      )
      heldRead = false
      if (!f.automaticSteeringRead)
        await page.getByRole('button', { name: '查询状态', exact: true }).click()
      recoveredSteering = await (await observed).json()
      assert.equal(recoveredSteering.data.items.length, 1)
      assert.equal(recoveredSteering.data.items[0].command_id, originalCommand.command_id)
      await expect(page.getByRole('button', { name: '重试原补充', exact: true })).toHaveCount(0)
      await expect(newConversation).toBeEnabled()
      await page.getByRole('button', { name: '打开会话导航', exact: true }).click()
      for (const button of await history.getByRole('button').all())
        await expect(button).toBeEnabled()
      await page.screenshot({
        path: join(f.evidence, 'steering-read-recovered-navigation.png'),
        fullPage: true
      })
      await page.getByRole('button', { name: '收起会话导航', exact: true }).click()
    } else if (navigationEnabled) {
      await newConversation.click()
      const confirmation = page.getByRole('dialog', { name: '确认离开', exact: true })
      await expect(confirmation).toBeVisible()
      discardPrompt = await confirmation.innerText()
      await confirmation.getByRole('button', { name: '放弃修改', exact: true }).click()
      afterNavigation = await page.locator('body').innerText()
      await page.getByRole('button', { name: '打开会话导航', exact: true }).click()
      const restored = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/v1/chat/history'
      )
      await page
        .getByRole('navigation', { name: '历史会话', exact: true })
        .getByRole('button')
        .first()
        .click()
      await restored
      afterReturn = await page.locator('body').innerText()
      await expect(page.getByRole('button', { name: '重试原补充', exact: true })).toHaveCount(0)
    }
    heldRead = false
    await writeFile(join(f.evidence, 'release-model'), 'release')
    await expect(page.getByText(/STREAM_FINISHED/).first()).toBeVisible({ timeout: 60000 })
    const status = await page.request.get(
      origin +
        `/api/v1/chat/runs/steering?session_id=${encodeURIComponent(f.session)}&run_id=${encodeURIComponent(receipt.execution_id)}`,
      { headers: { 'X-Channel-Token': f.token, 'X-Chat-User-Token': f.identity } }
    )
    assert.equal(status.status(), 200)
    const finalSteering = await status.json()
    assert.equal(finalSteering.data.items.length, f.steeringRejected ? 0 : 1)
    if (!f.steeringRejected)
      assert.equal(finalSteering.data.items[0].command_id, originalCommand.command_id)
    assert.equal(chats.length, 1)
    assert.equal(steeringPosts, f.steeringRejected && !f.rejectedCandidate ? 2 : 1)
    await writeFile(
      join(f.evidence, 'receipt.json'),
      JSON.stringify(
        {
          runId: receipt.execution_id,
          sessionId: f.session,
          originalCommand,
          acceptedCommand,
          rejectedRetry,
          recoveredSteering,
          finalSteering,
          unknownVisible,
          navigationEnabled,
          discardPrompt,
          afterNavigation,
          afterReturn,
          submissions: chats.length,
          steeringPosts,
          blockedSteeringReads,
          candidate: f.steeringCandidate,
          automaticSteeringRead: f.automaticSteeringRead
        },
        null,
        2
      )
    )
    process.stdout.write(
      'PASS: real accepted supplement with lost response inspected through navigation\n'
    )
  } else {
    await input.fill('关闭前的真实运行验收')
    const accepted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/chat' &&
        response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    const result = await accepted
    assert.equal(result.status(), 202)
    const receipt = (await result.json()).data
    await expect(page.getByText(f.reply, { exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: '停止运行', exact: true })).toHaveCount(0)
    const closeResponse = await page.request.post(origin + '/api/v1/chat/sessions/close', {
      headers: { Authorization: `Bearer ${f.adminToken}` },
      data: { session_id: f.session, payload: { reason: '真实关闭会话验收' } }
    })
    assert.equal(closeResponse.status(), 200)
    const closed = await closeResponse.json()
    assert.equal(closed.data.status, 'closed')
    const historyReady = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/chat/history'
    )
    await page.reload()
    assert.equal((await historyReady).status(), 200)
    await expect(page.getByText(f.reply, { exact: true }).first()).toBeVisible()
    const beforeAttempt = chats.length
    let rejected = null
    if (f.baseline) {
      await expect(input).toBeEnabled()
      await input.fill('已关闭会话不应允许编辑发送')
      const denied = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/chat' &&
          response.request().method() === 'POST'
      )
      await page.getByRole('button', { name: '发送消息', exact: true }).click()
      const response = await denied
      assert.ok(response.status() >= 400)
      rejected = { status: response.status(), body: await response.json() }
      assert.equal(chats.length - beforeAttempt, 1)
    } else {
      assert.equal(snapshots.at(-1).data.closed, true)
      assert.deepEqual(detailReads, [])
      await expect(input).toBeDisabled()
      await expect(page.getByLabel('选择文件')).toBeDisabled()
      await expect(page.getByRole('button', { name: '添加文件或图片', exact: true })).toBeDisabled()
      await expect(page.getByText(/会话已关闭/).first()).toBeVisible()
      assert.equal(chats.length - beforeAttempt, 0)
    }
    await page.screenshot({ path: join(f.evidence, 'closed-restored.png'), fullPage: true })
    if (f.baseline) await input.fill('')
    await page.getByRole('button', { name: '新建会话', exact: true }).click()
    await expect(input).toBeEnabled()
    await expect(page.getByText(f.reply, { exact: true })).toHaveCount(0)
    assert.deepEqual(errors, [])
    await writeFile(
      join(f.evidence, 'receipt.json'),
      JSON.stringify(
        {
          runId: receipt.execution_id,
          sessionId: f.session,
          snapshots,
          rejected,
          submissions: chats.length,
          detailReads,
          baseline: f.baseline
        },
        null,
        2
      )
    )
    process.stdout.write(
      'PASS: completed runtime, real close, restored closed session, and fresh composer\n'
    )
  }
} finally {
  if (page) await page.screenshot({ path: join(f.evidence, 'final-state.png'), fullPage: true })
  if (context) await context.tracing.stop({ path: join(f.evidence, 'browser-trace.zip') })
  if (browser) await browser.close()
  await vite.close()
}
