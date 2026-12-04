import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { useConversation } from './session'
import { emptyHistory } from './projection'

const response = (data: unknown) =>
  new Response(JSON.stringify({ code: 'OK', message: '成功', data, trace_id: 'history-test' }), {
    headers: { 'content-type': 'application/json' }
  })
const failure = (message: string, status = 500, code = 'READ_FAILED') =>
  new Response(JSON.stringify({ code, message, data: null, trace_id: 'history-test' }), {
    status,
    headers: { 'content-type': 'application/json' }
  })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
let wrapper: VueWrapper
let state: ReturnType<typeof useConversation>
let list: () => Promise<Response>
let history: (id: string, before: string | null) => Promise<Response>
let chat: () => Promise<Response>
let status: () => Promise<Response>
let events: ((signal?: AbortSignal | null) => Promise<Response>) | undefined
let calls: Array<{ path: string; method: string; search: string; signal?: AbortSignal | null }>
beforeEach(() => {
  localStorage.clear()
  calls = []
  list = async () => response([])
  history = async (id) => response({ ...emptyHistory(), session_id: id })
  chat = async () => response({ status: 'completed', execution_id: 'run' })
  status = async () => response({ status: 'running' })
  events = undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL, init: RequestInit = {}) => {
      const url = new URL(input)
      const path = url.pathname
      calls.push({ path, method: init.method ?? 'GET', search: url.search, signal: init.signal })
      if (path.endsWith('/chat/agents'))
        return response({
          channel_id: 'channel',
          items: [
            { id: 'agent', name: '助手', is_default: true },
            { id: 'archive', name: '档案助手', is_default: false }
          ]
        })
      if (path.endsWith('/chat/client-profile'))
        return response({ end_user_id: '42', identity_token: 'synthetic-history-reader' })
      if (path.endsWith('/chat/teams'))
        return response([
          {
            id: 'legacy-team',
            revision: 1,
            name: '历史团队',
            status: 'disabled',
            primary_agent_id: 'agent',
            members: [{ agent_id: 'agent' }]
          }
        ])
      if (path.endsWith('/chat/sessions'))
        return init.method === 'POST' ? response({ session_id: 'created' }) : list()
      if (path.endsWith('/chat/history'))
        return history(
          url.searchParams.get('session_id')!,
          url.searchParams.get('before_message_id')
        )
      if (path.endsWith('/chat')) return chat()
      if (path.endsWith('/chat/runs/status')) return status()
      if (path.endsWith('/chat/sessions/deliverables')) return response([])
      if (path.endsWith('/chat/limits'))
        return response({
          attachments: {
            max_file_bytes: 1000,
            max_files: 3,
            max_total_bytes: 2000,
            extensions: ['txt']
          },
          references: { max_items: 64, max_file_selectors: 20 }
        })
      if (path.endsWith('/chat/events'))
        return (
          events?.(init.signal) ??
          new Response(
            new ReadableStream({
              start(controller) {
                init.signal?.addEventListener('abort', () => controller.close(), { once: true })
              }
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          )
        )
      throw new Error(`Unexpected request: ${path}`)
    })
  )
  wrapper = mount(
    defineComponent({
      setup() {
        state = useConversation()
        return () => h('div')
      }
    })
  )
})
afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
})
const connect = () =>
  state.connect('http://localhost:8000', { mode: 'token', token: 'history-test-token' }, '访客')

describe('连接时恢复原会话', () => {
  it.each([
    ['client', 'agent:agent', 'agentId=agent', 'original-session'],
    ['client', 'agent:archive', 'agentId=archive', 'original-session'],
    ['client', 'team:legacy-team', 'team_id=legacy-team', 'original-session'],
    ['other-client', 'agent:archive', 'agentId=agent', ''],
    ['client', 'agent:unavailable', 'agentId=agent', '']
  ])(
    '仅按当前访客可用的对象读取目录（%s / %s）',
    async (clientRef, target, objectQuery, session) => {
      localStorage.setItem(
        'skillforge.chat.profile:http://localhost:8000:channel',
        JSON.stringify({ client_ref: 'client', identity_token: 'fixture-identity' })
      )
      if (session) list = async () => failure('目录暂时不可用')
      await state.connect(
        'http://localhost:8000',
        { mode: 'token', token: 'fixture-channel' },
        '访客',
        {
          clientRef,
          target,
          session: 'original-session'
        }
      )
      const reads = calls.filter(
        ({ path, method }) => path.endsWith('/chat/sessions') && method === 'GET'
      )
      expect(reads.map(({ search }) => Object.fromEntries(new URLSearchParams(search)))).toEqual([
        { end_user_id: '42', ...Object.fromEntries(new URLSearchParams(objectQuery)) }
      ])
      const historyReads = calls.filter(({ path }) => path.endsWith('/chat/history'))
      expect(
        historyReads.map(({ search }) => new URLSearchParams(search).get('session_id'))
      ).toEqual(session ? [session] : [])
      expect(state.sessionId.value).toBe(session)
      expect(state.history.value.session_id).toBe(session)
      expect(calls.some(({ path, method }) => path.endsWith('/chat') && method === 'POST')).toBe(
        false
      )
    }
  )
})

describe('重连后的会话历史分页', () => {
  it.each([29, 30, 31])('重连后可以找回离线期间的每条消息（新增 %i 条）', async (added) => {
    await connect()
    const messages = Array.from({ length: 5 + added }, (_, index) => ({
      message_id: `message-${index}`,
      role: 'user',
      content: `订单留言 ${index + 1}`
    }))
    let available = 5
    history = async (id, before) => {
      const end = before
        ? messages.findIndex((message) => message.message_id === before)
        : available
      const start = Math.max(0, end - 30)
      return response({
        ...emptyHistory(),
        session_id: id,
        messages: messages.slice(start, end),
        has_more: start > 0,
        next_before_message_id: start > 0 ? messages[start]!.message_id : undefined
      })
    }
    await state.openSession('existing')
    expect(state.history.value.has_more).toBe(false)
    available = messages.length
    await state.reconnect()
    if (added === 29) {
      expect(state.history.value.has_more).toBe(false)
    } else {
      expect(state.history.value.has_more).toBe(true)
      expect(state.history.value.messages.map(({ message_id }) => message_id)).toEqual(
        messages.slice(-30).map(({ message_id }) => message_id)
      )
      await state.loadEarlier()
    }
    expect(state.history.value.messages.map(({ message_id }) => message_id)).toEqual(
      messages.map(({ message_id }) => message_id)
    )
    expect(state.history.value.has_more).toBe(false)
  })

  it('事件游标过期重建历史时，旧分页响应不能夺回分页边界', async () => {
    await connect()
    const expired = deferred<Response>()
    events = () => {
      events = undefined
      return expired.promise
    }
    const stalePage = deferred<Response>()
    let latest = false
    const page = (messageId: string, hasMore: boolean, closed = false) =>
      response({
        ...emptyHistory(),
        session_id: 'existing',
        closed,
        messages: [{ message_id: messageId, role: 'user', content: messageId }],
        has_more: hasMore,
        next_before_message_id: hasMore ? messageId : undefined
      })
    history = async (_, before) =>
      before === 'old' ? stalePage.promise : page(latest ? 'latest' : 'old', true)
    await state.openSession('existing')
    const loading = state.loadEarlier()
    latest = true
    expired.resolve(failure('游标已过期', 409, 'EVENT_CURSOR_EXPIRED'))
    await vi.waitFor(() =>
      expect(state.history.value.messages.map(({ message_id }) => message_id)).toEqual(['latest'])
    )
    stalePage.resolve(page('older', false, true))
    await loading
    expect(state.history.value.messages.map(({ message_id }) => message_id)).toEqual(['latest'])
    expect(state.history.value.next_before_message_id).toBe('latest')
    expect(state.history.value.has_more).toBe(true)
    expect(state.sessionClosed.value).toBe(true)
  })
})

describe('关闭会话只读恢复', () => {
  it('历史关闭状态锁定写入，保留导航与新会话入口', async () => {
    await connect()
    history = async (id) => response({ ...emptyHistory(), session_id: id, closed: id === 'closed' })
    await state.openSession('closed')
    expect(state.sessionClosed.value).toBe(true)
    expect(state.composerLocked.value).toBe(true)
    expect(state.locked.value).toBe(false)
    state.draft.value = '保留在关闭会话的草稿'
    state.supplementDraft.value = '关闭后的补充'
    state.pendingSteering.value = {
      session_id: 'closed',
      run_id: 'run',
      command_id: 'original-command',
      text: '原补充'
    }
    const before = calls.length
    await state.submit()
    await state.submitSupplement(true)
    await state.upload([new File(['data'], 'closed.txt', { type: 'text/plain' })])
    state.reference({ label: '关闭后引用', source: { kind: 'message' } })
    expect(state.stagePastedText('关闭后的粘贴')).toBe(false)
    expect(calls.slice(before)).toEqual([])
    expect(state.references.value).toEqual([])
    expect(state.draft.value).toBe('保留在关闭会话的草稿')
    await state.openSession('other')
    expect(state.sessionId.value).toBe('other')
    expect(state.sessionClosed.value).toBe(false)
    expect(state.composerLocked.value).toBe(false)
    await state.openSession('closed')
    state.newSession()
    expect(state.sessionId.value).toBe('')
    expect(state.sessionClosed.value).toBe(false)
    expect(state.composerLocked.value).toBe(false)
  })

  it('同会话迟到的未关闭快照不复活编辑，较早分页也不能覆盖关闭事实', async () => {
    await connect()
    history = async (id) =>
      response({
        ...emptyHistory(),
        session_id: id,
        closed: true,
        has_more: true,
        next_before_message_id: 'earliest'
      })
    await state.openSession('closed')
    history = async (id) => response({ ...emptyHistory(), session_id: id, closed: false })
    await state.reconnect()
    expect(state.sessionClosed.value).toBe(true)
    expect(state.composerLocked.value).toBe(true)
    await state.loadEarlier()
    expect(state.sessionClosed.value).toBe(true)
    expect(state.locked.value).toBe(false)
    expect(calls.filter((call) => call.path.endsWith('/chat/sessions/detail'))).toEqual([])
  })

  it('加载更早消息发现同一会话已关闭时锁定输入并保留两页历史', async () => {
    await connect()
    const recent = { message_id: 'recent', role: 'user', content: '最近的订单记录' }
    const older = { message_id: 'older', role: 'user', content: '更早的订单记录' }
    history = async (id) =>
      response({
        ...emptyHistory(),
        session_id: id,
        messages: [recent],
        has_more: true,
        next_before_message_id: recent.message_id
      })
    await state.openSession('existing')
    expect(state.composerLocked.value).toBe(false)
    history = async (id) =>
      response({ ...emptyHistory(), session_id: id, closed: true, messages: [older] })
    await state.loadEarlier()
    expect(state.history.value.messages.map((message) => message.message_id)).toEqual([
      older.message_id,
      recent.message_id
    ])
    expect(state.sessionClosed.value).toBe(true)
    expect(state.composerLocked.value).toBe(true)
    state.draft.value = '不应发送'
    await state.submit()
    expect(calls.filter((call) => call.path.endsWith('/chat') && call.method === 'POST')).toEqual(
      []
    )
  })

  it('发送后读取的最新历史能够收敛关闭状态，不额外查询会话详情', async () => {
    await connect()
    await state.openSession('existing')
    expect(state.sessionClosed.value).toBe(false)
    history = async (id) => response({ ...emptyHistory(), session_id: id, closed: true })
    state.draft.value = '关闭前已受理的消息'
    await state.submit()
    expect(
      calls.filter((call) => call.path.endsWith('/chat') && call.method === 'POST')
    ).toHaveLength(1)
    expect(state.sessionClosed.value).toBe(true)
    expect(state.composerLocked.value).toBe(true)
    expect(state.locked.value).toBe(false)
    expect(calls.filter((call) => call.path.endsWith('/chat/sessions/detail'))).toEqual([])
  })
})

describe('历史列表与消息读取的失败恢复', () => {
  it('列表初次读取有独立加载与失败状态，显式重读只发GET并清除原读取错误', async () => {
    const pending = deferred<Response>()
    list = () => pending.promise
    const connecting = connect()
    await flushPromises()
    expect(state.sessionsLoading.value).toBe(true)
    expect(state.loading.value).toBe(false)
    pending.resolve(failure('历史列表暂时不可用'))
    await connecting
    expect(state.sessionsLoading.value).toBe(false)
    expect(state.sessionsError.value).toContain('历史列表暂时不可用')
    expect(state.error.value).toBe(state.sessionsError.value)
    list = async () =>
      response([{ session_id: 'old-session', summary: '已有会话', message_count: 2 }])
    await state.refreshSessions()
    expect(state.sessions.value.map((item) => item.session_id)).toEqual(['old-session'])
    expect(state.sessionsError.value).toBe('')
    expect(state.error.value).toBe('')
    expect(
      calls.filter((call) => call.path.endsWith('/chat/sessions')).map((call) => call.method)
    ).toEqual(['GET', 'GET'])
  })

  it('已有列表刷新失败保留旧会话，列表重试不清除其他操作的反馈', async () => {
    list = async () => response([{ session_id: 'old-session', message_count: 2 }])
    await connect()
    list = async () => failure('列表刷新失败')
    await state.refreshSessions()
    expect(state.sessions.value).toHaveLength(1)
    state.error.value = '另一个操作需要处理'
    list = async () => response([])
    await state.refreshSessions()
    expect(state.error.value).toBe('另一个操作需要处理')
  })

  it('会话读取失败可原地重读，刷新失败保留已读内容和输入草稿', async () => {
    await connect()
    history = async () => failure('会话记录读取失败')
    await state.openSession('existing')
    expect(state.historyReadFailed.value).toBe(true)
    expect(state.sessionId.value).toBe('existing')
    expect(state.history.value.messages).toHaveLength(0)
    state.draft.value = '保留输入草稿'
    history = async (id) =>
      response({
        ...emptyHistory(),
        session_id: id,
        messages: [
          { message_id: 'saved', message_version: 1, role: 'assistant', content: '已保存的回复' }
        ]
      })
    await state.reconnect()
    expect(state.historyReadFailed.value).toBe(false)
    expect(state.history.value.messages[0]?.content).toBe('已保存的回复')
    history = async () => failure('后台刷新失败')
    await state.reconnect()
    expect(state.historyReadFailed.value).toBe(true)
    expect(state.history.value.messages[0]?.content).toBe('已保存的回复')
    expect(state.draft.value).toBe('保留输入草稿')
    expect(
      calls
        .filter((call) => call.path.endsWith('/chat/history'))
        .every((call) => call.method === 'GET')
    ).toBe(true)
  })

  it('切换会话后旧读取失败不能把新会话标为失败', async () => {
    await connect()
    const old = deferred<Response>()
    history = (id) =>
      id === 'old' ? old.promise : Promise.resolve(response({ ...emptyHistory(), session_id: id }))
    const opening = state.openSession('old')
    await flushPromises()
    await state.openSession('new')
    old.resolve(failure('旧会话读取失败'))
    await opening
    expect(state.sessionId.value).toBe('new')
    expect(state.historyReadFailed.value).toBe(false)
    expect(state.error.value).toBe('')
  })

  it('旧会话运行状态读取迟到失败不能切断新会话观察', async () => {
    await connect()
    const oldStatus = deferred<Response>()
    status = () => oldStatus.promise
    history = async (id) =>
      response({
        ...emptyHistory(),
        session_id: id,
        messages:
          id === 'old'
            ? [{ role: 'assistant', state: 'streaming', root_run_id: 'old-run', content: '处理中' }]
            : []
      })
    const opening = state.openSession('old')
    await flushPromises()
    expect(calls.some((call) => call.path.endsWith('/chat/runs/status'))).toBe(true)
    await state.openSession('new')
    await flushPromises()
    const subscriptions = () => calls.filter((call) => call.path.endsWith('/chat/events'))
    const current = subscriptions().find((call) => call.search.includes('session_id=new'))!
    expect(current).toBeDefined()
    expect(current.signal?.aborted).toBe(false)
    // 模拟已取消的旧 GET 仍迟到失败，不能让其接管当前订阅的 AbortController。
    oldStatus.resolve(failure('旧运行状态读取失败'))
    await opening
    await flushPromises()
    expect(state.sessionId.value).toBe('new')
    expect(current.signal?.aborted).toBe(false)
    expect(
      subscriptions().map((call) => new URLSearchParams(call.search).get('session_id'))
    ).toEqual(['new'])
    expect(state.error.value).toBe('')
  })

  it.each(['existing', 'created'])(
    '%s 会话读取失败后保留草稿，恢复观察前不能发送',
    async (kind) => {
      await connect()
      history = async () => failure('会话记录读取失败')
      if (kind === 'existing') await state.openSession('existing')
      state.draft.value = '保留的输入'
      if (kind === 'created') await state.submit()
      expect(state.historyReadFailed.value).toBe(true)
      expect(state.sessionId.value).toBe(kind)
      await state.submit()
      expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(0)
      expect(state.draft.value).toBe('保留的输入')
      history = async (id) =>
        response({
          ...emptyHistory(),
          session_id: id,
          has_more: true,
          next_before_message_id: 'page'
        })
      await state.reconnect()
      expect(state.historyReadFailed.value).toBe(false)
      expect(state.history.value.has_more).toBe(true)
      expect(state.history.value.next_before_message_id).toBe('page')
      await state.loadEarlier()
      expect(calls.filter((call) => call.path.endsWith('/chat/history')).at(-1)?.search).toContain(
        'before_message_id=page'
      )
      expect(calls.filter((call) => call.path.endsWith('/chat/events'))).toHaveLength(1)
      expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(0)
      await state.submit()
      expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(1)
    }
  )

  it('读取失败期间保留结果未知的原请求，恢复只读且不自动重发', async () => {
    await connect()
    await state.openSession('existing')
    chat = async () => {
      throw new TypeError('网络中断')
    }
    state.draft.value = '原输入'
    await state.submit()
    const original = state.pendingInput.value
    expect(original).toBeDefined()
    history = async () => failure('会话记录读取失败')
    await state.reconnect()
    await state.submit(undefined, true)
    expect(state.pendingInput.value).toBe(original)
    expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(1)
    history = async (id) => response({ ...emptyHistory(), session_id: id })
    await state.reconnect()
    expect(state.pendingInput.value).toBe(original)
    expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(1)
  })

  it('历史读取被 403 拒绝时不发送，保留草稿并提供恢复状态', async () => {
    await connect()
    history = async () => failure('无权读取会话', 403)
    await state.openSession('existing')
    state.draft.value = '保留草稿'
    await state.submit()
    expect(state.historyReadFailed.value).toBe(true)
    expect(state.draft.value).toBe('保留草稿')
    expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(0)
  })

  it('历史读取返回 401 时按身份失效断开，不能继续发送', async () => {
    await connect()
    await state.openSession('existing')
    chat = async () => {
      throw new TypeError('网络中断')
    }
    state.draft.value = '结果未知的输入'
    await state.submit()
    expect(state.pendingInput.value).toBeDefined()
    history = async () => failure('身份已失效', 401)
    await state.reconnect()
    expect(state.client.value).toBeUndefined()
    expect(state.sessionId.value).toBe('')
    expect(state.pendingInput.value).toBeUndefined()
    expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(1)
  })

  it('恢复时历史尚未包含已确认输入，保留本地临时消息直到持久记录出现', async () => {
    await connect()
    await state.openSession('existing')
    state.draft.value = '已受理的输入'
    await state.submit()
    const message = state.history.value.messages.find((item) => item.content === '已受理的输入')
    expect(message).toBeDefined()
    await state.reconnect()
    expect(
      state.history.value.messages.find((item) => item.message_id === message?.message_id)
    ).toBeDefined()
    expect(calls.filter((call) => call.path.endsWith('/chat'))).toHaveLength(1)
  })
})
