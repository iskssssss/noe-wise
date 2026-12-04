import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequestError } from './client'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, reactive } from 'vue'
import { ChatMessageBox, ChatPopover, ChatUpload } from './ui/controls'
import App from './App.vue'
import TeamManager from './ui/TeamManager.vue'
import WorkspaceStatus from './ui/WorkspaceStatus.vue'
import PendingForm from './ui/PendingForm.vue'
import TaskDetailsPanel from './ui/TaskDetailsPanel.vue'
import ArtifactPanel from './ui/ArtifactPanel.vue'
import ConversationTimeline from './ui/ConversationTimeline.vue'
import { readFileSync } from 'node:fs'
import type {
  Attachment,
  ChatInput,
  Credentials,
  Media,
  Message,
  Pending,
  Process,
  Reference,
  Session,
  SteeringInput,
  SteeringState,
  Team,
  Work
} from './protocol'
import type { PastedTextAttachment } from './pastedText'
import type { ChatSelection } from './session'
const holder = vi.hoisted(() => ({ state: undefined as unknown as ReturnType<typeof createState> }))
vi.mock('./session', () => ({ useConversation: () => holder.state }))
const stylesheet = document.createElement('style')
const resizeCallbacks = new Map<Element, () => void>()
const animationFrames = new Map<number, FrameRequestCallback>()
let animationTime = 0
let animationId = 0
const motionPreference = {
  matches: false,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn()
}
function advanceFrames(count = 1) {
  for (let index = 0; index < count; index++) {
    animationTime += 16
    const pending = [...animationFrames.values()]
    animationFrames.clear()
    pending.forEach((callback) => callback(animationTime))
  }
}
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: vi.fn()
  })
  stylesheet.textContent = readFileSync('src/style.css', 'utf8')
  document.head.append(stylesheet)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        resizeCallbacks.set(element, this.callback)
      }
      unobserve() {}
      disconnect() {}
    }
  )
})
afterAll(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  stylesheet.remove()
  vi.unstubAllGlobals()
})
function createState() {
  return reactive({
    client: {
      json: vi.fn(async (_path: string, _method?: string, _body?: unknown): Promise<unknown> => ({
        items: [
          { command: '/plan', title: '规划', description: '规划命令' },
          { command: '/goal', title: '目标', description: '目标命令' }
        ]
      }))
    },
    target: '',
    userId: 'u',
    clientRef: 'c',
    selectedTarget: {},
    sessionId: '',
    agents: [{ id: 'a', name: '助手' }],
    teams: [] as Team[],
    sessions: [] as Session[],
    targetName: '助手',
    connection: '已连接',
    runId: '',
    runStatus: '',
    history: {
      closed: false,
      messages: [] as Message[],
      processes: [] as Process[],
      work_plans: [] as Work[],
      pending_interactions: [] as Pending[],
      has_more: false,
      collaboration: { active: false, pending: false, selected_active: false }
    },
    draft: '',
    supplementDraft: '',
    inputMode: 'message',
    get composerDraft(): string {
      return this.inputMode === 'supplement' ? this.supplementDraft : this.draft
    },
    set composerDraft(value: string) {
      if (this.inputMode === 'supplement') this.supplementDraft = value
      else this.draft = value
    },
    runStates: {} as Record<string, string>,
    artifacts: [],
    artifactsRevision: 0,
    artifactsLoading: false,
    artifactsError: '',
    steering: undefined as SteeringState | undefined,
    steeringSending: false,
    steeringLoading: false,
    steeringError: '',
    pendingSteering: undefined as SteeringInput | undefined,
    canSteer: false,
    submitSupplement: vi.fn(),
    refreshSteering: vi.fn(),
    refreshArtifacts: vi.fn(),
    setInputMode(mode: string) {
      this.inputMode = mode
    },
    attachments: [] as Attachment[],
    pastedTexts: [] as PastedTextAttachment[],
    attachmentFiles: {} as Record<string, File>,
    attachmentTexts: {} as Record<string, string>,
    stagePastedText: vi.fn((_text: string, _start?: number, _end?: number) => false),
    removePastedText: vi.fn(),
    removeAttachment: vi.fn(),
    restorePastedText: vi.fn((_id: string): number | undefined => undefined),
    restoreAttachmentText: vi.fn((_id: string): number | undefined => undefined),
    images: [] as Media[],
    references: [] as Reference[],
    error: '',
    notice: '',
    locked: false,
    get sessionClosed(): boolean {
      return this.history.closed
    },
    get targetDisabled(): boolean {
      return this.teams.some(
        (team) => this.target === `team:${team.id}` && team.status === 'disabled'
      )
    },
    get composerLocked(): boolean {
      return this.locked || this.sessionClosed || this.targetDisabled
    },
    active: false,
    uploading: false,
    sending: false,
    connecting: false,
    targetsLoading: false,
    targetsError: '',
    refreshTargets: vi.fn(async () => {}),
    cancelling: false,
    cancelUnconfirmed: false,
    cancelRetrying: false,
    loading: false,
    loadEarlier: vi.fn(async () => {}),
    refreshSessions: vi.fn(async () => {}),
    openSession: vi.fn(),
    pendingInput: undefined as ChatInput | undefined,
    reconnect: vi.fn(),
    upload: vi.fn(async () => {}),
    submit: vi.fn(),
    ensureSession: vi.fn(async () => 's'),
    cancel: vi.fn(),
    retryCancel: vi.fn(),
    newSession: vi.fn(),
    changeTarget: vi.fn(),
    disconnect: vi.fn(),
    connect: vi.fn<
      (
        address: string,
        credentials: Credentials,
        name: string,
        saved?: ChatSelection
      ) => Promise<void>
    >(async () => {}),
    fail: vi.fn()
  })
}
beforeEach(() => {
  resizeCallbacks.clear()
  animationFrames.clear()
  animationTime = 0
  animationId = 0
  motionPreference.matches = false
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++animationId
    animationFrames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => animationFrames.delete(id))
  vi.stubGlobal('matchMedia', (query: string) =>
    query.includes('prefers-reduced-motion')
      ? motionPreference
      : { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  )
  sessionStorage.clear()
  holder.state = createState()
})
it('空对象目录说明配置原因并能重读，读取失败与等待不伪装为空，恢复对象后允许选择', async () => {
  holder.state.agents = []
  const wrapper = mount(App, { attachTo: document.body })
  try {
    await flushPromises()
    expect(wrapper.text()).toContain('当前连接暂无可用对话对象')
    expect(wrapper.text()).toContain('联系机构管理员核对当前渠道')
    expect(wrapper.text()).not.toContain('今天想完成什么')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '重新读取对话对象')!
      .trigger('click')
    expect(holder.state.refreshTargets).toHaveBeenCalledOnce()
    holder.state.targetsLoading = true
    await flushPromises()
    expect(wrapper.text()).toContain('正在读取对话对象')
    expect(wrapper.text()).not.toContain('当前连接暂无可用对话对象')
    holder.state.targetsLoading = false
    holder.state.targetsError = '连接中断'
    await flushPromises()
    expect(wrapper.text()).toContain('对话对象尚未读取完整')
    expect(wrapper.text()).not.toContain('当前连接暂无可用对话对象')
    holder.state.targetsError = ''
    holder.state.agents = [{ id: 'a', name: '恢复的助手' }]
    await flushPromises()
    expect(wrapper.text()).toContain('今天想完成什么')
    expect(wrapper.text()).not.toContain('对话对象尚未读取完整')
    expect(holder.state.submit).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
  }
})

describe('对话任务入口与单一侧栏', () => {
  it('团队面板刷新成员目录后同步会话对象选项，不切换当前会话或清空草稿', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'a'
    holder.state.draft = '未发送需求'
    const wrapper = mount(App)
    try {
      await flushPromises()
      const catalog = [
        {
          id: 'a',
          name: '助手',
          is_default: true,
          delegation_config: { enabled: true, target_agent_ids: ['reviewer'] }
        },
        {
          id: 'reviewer',
          name: '复核员',
          is_default: false,
          delegation_config: { enabled: false, target_agent_ids: [] }
        }
      ]
      wrapper.getComponent(TeamManager).vm.$emit('agents-updated', catalog)
      await flushPromises()
      expect(wrapper.getComponent(TeamManager).props('agents')).toEqual(catalog)
      expect(holder.state.agents).toEqual(catalog)
      expect(holder.state.sessionId).toBe('s')
      expect(holder.state.target).toBe('a')
      expect(holder.state.draft).toBe('未发送需求')
    } finally {
      wrapper.unmount()
    }
  })
  it('任务空态开启规划保留已有草稿，原请求失败后重试沿用命令身份', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'a'
    holder.state.draft = '我已写好的需求'
    let attempt = 0
    const requests: unknown[] = []
    holder.state.client.json.mockImplementation(async (path: string, ...args: unknown[]) => {
      if (path === '/chat/runs/plan-mode') {
        requests.push(args[1])
        if (++attempt === 1) throw new Error('回执未收到')
        return { active: true, pending: false, selected_active: true }
      }
      return { items: [] }
    })
    const wrapper = mount(App, { attachTo: document.body })
    try {
      await flushPromises()
      wrapper.findComponent(TaskDetailsPanel).vm.$emit('plan')
      await flushPromises()
      expect(holder.state.history.collaboration.selected_active).toBe(false)
      expect(holder.state.draft).toBe('我已写好的需求')
      wrapper.findComponent(TaskDetailsPanel).vm.$emit('plan')
      await flushPromises()
      expect(requests).toHaveLength(2)
      expect(requests[1]).toEqual(requests[0])
      expect(holder.state.history.collaboration.selected_active).toBe(true)
      expect(holder.state.draft).toBe('我已写好的需求')
      expect(document.activeElement?.id).toBe('message-input')
      expect(holder.state.submit).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['token', 'hmac'])('从断开状态恢复 %s 凭据后自动打开原会话', async (mode) => {
    const connectedClient = holder.state.client
    Object.assign(holder.state, { client: undefined })
    holder.state.connect.mockImplementation(async (_address, _credentials, _name, saved) => {
      holder.state.client = connectedClient
      holder.state.target = saved!.target
      holder.state.sessionId = saved!.session!
    })
    sessionStorage.setItem(
      'skillforge.chat.connection',
      JSON.stringify({
        address: 'http://localhost',
        mode,
        token: mode === 'token' ? 'test-token' : '',
        apiKey: mode === 'hmac' ? 'test-key' : '',
        secret: mode === 'hmac' ? 'test-secret' : '',
        name: '巡检'
      })
    )
    sessionStorage.setItem(
      'skillforge.chat.selection',
      JSON.stringify({
        clientRef: 'c',
        target: 'agent:a',
        session: 'original-session'
      })
    )
    const wrapper = mount(App, {
      global: {
        stubs: {
          TeamManager: true,
          BrowserDevices: true,
          WorkspaceStatus: true,
          ArtifactPanel: true
        }
      }
    })
    try {
      await flushPromises()
      expect(holder.state.connect).toHaveBeenCalledWith(
        'http://localhost',
        mode === 'token'
          ? { mode: 'token', token: 'test-token' }
          : { mode: 'hmac', apiKey: 'test-key', secret: 'test-secret' },
        '巡检',
        { clientRef: 'c', target: 'agent:a', session: 'original-session' }
      )
      expect(holder.state.sessionId).toBe('original-session')
      expect(wrapper.find('.connect-card').exists()).toBe(false)
      expect(holder.state.submit).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['original-session', ''])(
    '连接完成前保留上一次的会话选择（结果 %s）',
    async (session) => {
      const connectedClient = holder.state.client
      Object.assign(holder.state, { client: undefined })
      let finishConnection!: () => void
      const pendingConnection = new Promise<void>((resolve) => {
        finishConnection = resolve
      })
      const selection = { clientRef: 'c', target: 'agent:a', session: 'original-session' }
      sessionStorage.setItem('skillforge.chat.selection', JSON.stringify(selection))
      sessionStorage.setItem(
        'skillforge.chat.connection',
        JSON.stringify({ address: 'http://localhost', mode: 'token', token: 'test', name: '测试' })
      )
      holder.state.connect.mockImplementation(async () => {
        holder.state.connecting = true
        holder.state.client = connectedClient
        holder.state.target = 'agent:a'
        await pendingConnection
        holder.state.sessionId = session
        holder.state.connecting = false
      })
      const wrapper = mount(App)
      try {
        await flushPromises()
        expect(holder.state.connect).toHaveBeenCalledOnce()
        expect(JSON.parse(sessionStorage.getItem('skillforge.chat.selection')!)).toEqual(selection)
        finishConnection()
        await flushPromises()
        expect(JSON.parse(sessionStorage.getItem('skillforge.chat.selection')!)).toEqual({
          ...selection,
          session
        })
      } finally {
        finishConnection()
        wrapper.unmount()
      }
    }
  )
  it('未知取消显示显式继续入口，在途禁用且确认后移除', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 's'
    holder.state.cancelling = true
    holder.state.cancelUnconfirmed = true
    const wrapper = mount(App, { attachTo: document.body })
    try {
      await flushPromises()
      const retry = () => wrapper.findAll('button').find((item) => item.text() === '继续取消')!
      expect(wrapper.text()).toContain('取消结果尚未确认')
      expect(holder.state.retryCancel).not.toHaveBeenCalled()
      await retry().trigger('click')
      expect(holder.state.retryCancel).toHaveBeenCalledOnce()
      expect(holder.state.cancel).not.toHaveBeenCalled()
      holder.state.cancelRetrying = true
      await flushPromises()
      expect(retry().attributes('disabled')).toBeDefined()
      await retry().trigger('click')
      expect(holder.state.retryCancel).toHaveBeenCalledOnce()
      holder.state.cancelRetrying = false
      holder.state.cancelUnconfirmed = false
      holder.state.cancelling = false
      await flushPromises()
      expect(retry()).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['pending', 'sending'])(
    '补充处于 %s 时锁定导航，原命令恢复入口保持可用',
    async (mode) => {
      holder.state.target = 'agent:a'
      holder.state.sessionId = 's'
      holder.state.sessions = [
        { session_id: 'other', displayTitle: '另一个会话', message_count: 1 } as Session
      ]
      holder.state.supplementDraft = '原补充'
      holder.state.pendingSteering = {
        command_id: 'original-command',
        run_id: 'run',
        text: '原补充'
      } as SteeringInput
      holder.state.steeringSending = mode === 'sending'
      holder.state.locked = true
      const confirmation = vi.spyOn(ChatMessageBox, 'confirm')
      const wrapper = mount(App, {
        attachTo: document.body,
        global: { stubs: { TeamManager: true, WorkspaceStatus: true } }
      })
      try {
        await flushPromises()
        expect(wrapper.get('#message-input').attributes('disabled')).toBeDefined()
        expect(holder.state.supplementDraft).toBe('原补充')
        await wrapper.get('button[aria-label="新建会话"]').trigger('click')
        await flushPromises()
        expect(holder.state.newSession).not.toHaveBeenCalled()
        expect(confirmation).not.toHaveBeenCalled()
        await wrapper.get('button[aria-label="打开会话导航"]').trigger('click')
        await flushPromises()
        const historical = wrapper.get('nav[aria-label="历史会话"] button')
        expect(historical.attributes('disabled')).toBeDefined()
        if (mode === 'pending') {
          const action = (label: string) =>
            wrapper.findAll('button').find((item) => item.text() === label)!
          await action('查询状态').trigger('click')
          await action('重试原补充').trigger('click')
          expect(holder.state.refreshSteering).toHaveBeenCalledOnce()
          expect(holder.state.submitSupplement).toHaveBeenCalledWith(true)
        }
        holder.state.pendingSteering = undefined
        holder.state.steeringSending = false
        holder.state.supplementDraft = ''
        holder.state.locked = false
        await flushPromises()
        expect(historical.attributes('disabled')).toBeUndefined()
        await wrapper.get('button[aria-label="新建会话"]').trigger('click')
        await flushPromises()
        expect(holder.state.newSession).toHaveBeenCalledOnce()
      } finally {
        wrapper.unmount()
      }
    }
  )

  it('关闭会话显示只读提示并禁用输入上传发送，新建会话仍可使用', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 'closed'
    holder.state.history.closed = true
    holder.state.draft = '关闭前的草稿'
    holder.state.newSession.mockImplementation(() => {
      holder.state.sessionId = ''
      holder.state.history.closed = false
      holder.state.draft = ''
    })
    const wrapper = mount(App, {
      attachTo: document.body,
      global: {
        stubs: {
          TeamManager: true,
          ArtifactPanel: true,
          BrowserDevices: true,
          WorkspaceStatus: true
        }
      }
    })
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('会话已关闭')
      expect(wrapper.get('#message-input').attributes('disabled')).toBeDefined()
      expect(wrapper.get('input[aria-label="选择文件"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('button[aria-label="发送消息"]').attributes('disabled')).toBeDefined()
      const create = wrapper.get('button[aria-label="新建会话"]')
      expect(create.attributes('disabled')).toBeUndefined()
      expect(holder.state.locked).toBe(false)
      holder.state.draft = ''
      await flushPromises()
      await create.trigger('click')
      await flushPromises()
      expect(holder.state.newSession).toHaveBeenCalledOnce()
      expect(wrapper.get('#message-input').attributes('disabled')).toBeUndefined()
      expect(wrapper.get('input[aria-label="选择文件"]').attributes('disabled')).toBeUndefined()
      expect(holder.state.submit).not.toHaveBeenCalled()
      expect(holder.state.upload).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('取消关闭当前侧栏后不提前更改成果选择', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 's'
    let allowClose = false
    const teamStub = defineComponent({
      setup(_, { expose }) {
        expose({ requestClose: async () => allowClose })
        return () => null
      }
    })
    const wrapper = mount(App, {
      global: { stubs: { TeamManager: teamStub, ArtifactPanel: true, BrowserDevices: true } }
    })
    try {
      await flushPromises()
      await wrapper.get('button[aria-label="打开会话导航"]').trigger('click')
      const teamButton = wrapper.findAll('button').find((item) => item.text().includes('团队管理'))!
      await teamButton.trigger('click')
      wrapper.findComponent(ConversationTimeline).vm.$emit('artifact', 'artifact-1')
      await flushPromises()
      expect(wrapper.findComponent(ArtifactPanel).props('selectedId')).toBe('')
      expect(wrapper.findComponent(ArtifactPanel).props('modelValue')).toBe(false)
      expect(holder.state.refreshArtifacts).not.toHaveBeenCalled()
      allowClose = true
      wrapper.findComponent(ConversationTimeline).vm.$emit('artifact', 'artifact-1')
      await flushPromises()
      expect(wrapper.findComponent(ArtifactPanel).props('selectedId')).toBe('artifact-1')
      expect(wrapper.findComponent(ArtifactPanel).props('modelValue')).toBe(true)
      expect(holder.state.refreshArtifacts).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })
  it('重新打开成果时读取当前列表，恢复失败提示且不重复在途读取', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 's'
    holder.state.artifactsError = '上次读取失败'
    holder.state.refreshArtifacts.mockImplementation(async () => {
      holder.state.artifactsError = ''
      holder.state.artifactsLoading = true
    })
    const wrapper = mount(App, {
      global: { stubs: { TeamManager: true, BrowserDevices: true, WorkspaceStatus: true } }
    })
    try {
      await flushPromises()
      const open = wrapper.findAll('button').find((item) => item.text() === '成果')!
      await open.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('正在读取成果')
      expect(holder.state.artifactsError).toBe('')
      await wrapper.get('button[aria-label="关闭成果面板"]').trigger('click')
      await open.trigger('click')
      await flushPromises()
      expect(holder.state.refreshArtifacts).toHaveBeenCalledOnce()
      holder.state.artifactsLoading = false
      await flushPromises()
      expect(wrapper.text()).toContain('成果会出现在这里')
      await wrapper.get('button[aria-label="关闭成果面板"]').trigger('click')
      await open.trigger('click')
      await flushPromises()
      expect(holder.state.refreshArtifacts).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
  })
  it('终止后准确展示状态并恢复发送入口，隐藏停止按钮', async () => {
    holder.state.target = 'agent:a'
    holder.state.runStatus = 'terminated'
    holder.state.draft = '新的消息'
    const wrapper = mount(App, {
      global: {
        stubs: {
          TeamManager: true,
          WorkspaceStatus: true,
          ArtifactPanel: true,
          BrowserDevices: true
        }
      }
    })
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('已终止')
      expect(wrapper.find('button[aria-label="停止运行"]').exists()).toBe(false)
      expect(wrapper.find('button[aria-label="正在取消运行"]').exists()).toBe(false)
      expect(wrapper.get('#message-input').attributes('disabled')).toBeUndefined()
      expect(wrapper.get('button[aria-label="发送消息"]').attributes('disabled')).toBeUndefined()
      expect(holder.state.submit).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it('显式目标没有普通聊天消息时，执行中不显示新会话欢迎页', async () => {
    holder.state.target = 'agent:a'
    holder.state.active = true
    const wrapper = mount(App, {
      global: {
        stubs: {
          TeamManager: true,
          WorkspaceStatus: true,
          ArtifactPanel: true,
          BrowserDevices: true
        }
      }
    })
    try {
      expect(wrapper.find('.empty-state').exists()).toBe(false)
      holder.state.active = false
      await flushPromises()
      expect(wrapper.find('.empty-state').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('结果和输入留在对话中，显式查看任务才打开侧栏，后续进度保留旧任务选择及输入焦点', async () => {
    const old: Work = {
      work_id: 'old',
      input_id: 'input',
      session_id: 's',
      run_id: 'r',
      revision: 1,
      status: 'active',
      run_status: 'running',
      plan_revision: 2,
      approval_required: true,
      title: '经营复核',
      tasks: [
        {
          task_id: 'one',
          task_kind: 'plan',
          executor_type: 'PRIMARY',
          title: '读取原始数据',
          agent_name: '主助手',
          status: 'waiting',
          details_access: 'not_started'
        }
      ],
      results: []
    }
    holder.state.target = 'agent:a'
    holder.state.sessionId = 's'
    holder.state.history.work_plans = [old]
    holder.state.history.messages = [
      { message_id: 'input', message_version: 1, role: 'user', content: '核对经营数据' },
      {
        message_id: 'reply',
        message_version: 1,
        role: 'assistant',
        content: '已完成的核对结果',
        state: 'completed',
        phase: 'final'
      }
    ]
    holder.state.client.json.mockImplementation(async () => ({ items: [old] }))
    const wrapper = mount(App, {
      attachTo: document.body,
      global: {
        stubs: {
          TeamManager: true,
          WorkspaceStatus: true,
          ArtifactPanel: true,
          BrowserDevices: true
        }
      }
    })
    try {
      expect(wrapper.get('[data-message-id="reply"]').text()).toContain('已完成的核对结果')
      expect(wrapper.find('.task-details-panel').exists()).toBe(false)
      expect(wrapper.find('.task-plan-card ol').exists()).toBe(false)
      expect(wrapper.get('.task-plan-card').text()).toContain('第 2 版')
      await wrapper.get('.task-plan-card button').trigger('click')
      await flushPromises()
      expect(wrapper.get('.workspace').classes()).toContain('has-tasks')
      expect(wrapper.findAll('.task-details-panel')).toHaveLength(1)
      expect(wrapper.find('.task-details-panel dialog').exists()).toBe(true)
      expect(wrapper.get('.task-details-panel dialog').classes()).not.toContain('chat-drawer')
      const input = wrapper.get('.composer-dock textarea')
      await input.setValue('继续写下一条消息')
      ;(input.element as HTMLTextAreaElement).focus()
      holder.state.history.work_plans = [
        { ...old, revision: 2 },
        { ...old, work_id: 'new', input_id: 'new-input' }
      ]
      await flushPromises()
      expect(wrapper.findComponent(TaskDetailsPanel).props('selectedId')).toBe('old')
      expect(document.activeElement).toBe(input.element)
      expect(input.attributes('disabled')).toBeUndefined()
      expect(holder.state.draft).toBe('继续写下一条消息')
      await wrapper.get('[aria-label="关闭任务详情"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.task-details-panel').exists()).toBe(false)
      expect(wrapper.get('[data-message-id="reply"]').text()).toContain('已完成的核对结果')
    } finally {
      wrapper.unmount()
    }
  })
})

describe('顶部执行状态', () => {
  it('挂起执行展示通用中文状态，不将挂起推断为计划待批', async () => {
    holder.state.target = 'agent:a'
    holder.state.runStatus = 'suspended'
    const wrapper = mount(App, {
      global: {
        stubs: {
          TeamManager: true,
          WorkspaceStatus: true,
          ArtifactPanel: true,
          BrowserDevices: true
        }
      }
    })
    try {
      expect(wrapper.get('.connection-status').text()).toBe('已连接 · 已挂起')
      holder.state.runStatus = 'waiting_hitl'
      await flushPromises()
      expect(wrapper.get('.connection-status').text()).toBe('已连接 · 等待你的输入')
    } finally {
      wrapper.unmount()
    }
  })
})

describe('长文本粘贴附件接入', () => {
  function renderComposer() {
    holder.state.target = 'agent:a'
    return mount(App, {
      attachTo: document.body,
      global: {
        stubs: {
          TeamManager: true,
          WorkspaceStatus: true,
          ArtifactPanel: true,
          BrowserDevices: true
        }
      }
    })
  }
  it.each(['完整命令', '命令前缀', '中间选区'] as const)(
    '长目标%s原生粘贴保留完整目标并只发目标创建',
    async (mode) => {
      const long = '详细目标要求'.repeat(450)
      const original =
        mode === '完整命令' ? '' : mode === '命令前缀' ? '/goal ' : '/goal 前文待替换后文'
      const text = mode === '完整命令' ? '/goal ' + long : long
      const start = mode === '中间选区' ? original.indexOf('待替换') : original.length
      const end = mode === '中间选区' ? start + '待替换'.length : start
      const pasted = original.slice(0, start) + text + original.slice(end)
      holder.state.draft = original
      holder.state.sessionId = 's'
      holder.state.stagePastedText.mockReturnValue(true)
      holder.state.client.json.mockImplementation(async (path) =>
        path === '/chat/goals/create'
          ? {
              goal: {
                objective: pasted.slice(6),
                state: 'ACTIVE',
                rounds_started: 0,
                max_rounds: 256
              }
            }
          : { items: [] }
      )
      const wrapper = renderComposer()
      try {
        const input = wrapper.get<HTMLTextAreaElement>('#message-input')
        input.element.setSelectionRange(start, end)
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => text } })
        input.element.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
        expect(holder.state.stagePastedText).not.toHaveBeenCalled()
        // jsdom does not perform native clipboard insertion; apply the unchanged browser action.
        await input.setValue(pasted)
        await wrapper.get('.composer-form').trigger('submit')
        await flushPromises()
        expect(holder.state.client.json).toHaveBeenCalledWith('/chat/goals/create', 'POST', {
          session_id: 's',
          command_id: expect.any(String),
          objective: pasted.slice(6),
          max_rounds: 256
        })
        expect(holder.state.submit).not.toHaveBeenCalled()
        expect(holder.state.upload).not.toHaveBeenCalled()
        expect(holder.state.draft).toBe('')
        expect(holder.state.refreshSessions).toHaveBeenCalledOnce()
        expect(holder.state.notice).toBe(
          '持续目标：进行中 · 已自动继续 0/256 轮。完整目标可在“会话工具”中查看。'
        )
        expect(holder.state.notice).not.toContain(long)
        expect(holder.state.notice.length).toBeLessThan(100)
      } finally {
        wrapper.unmount()
      }
    }
  )
  it('手输目标命令时先确认能力，缺少工具不创建会话且保留正文', async () => {
    holder.state.draft = '/goal --rounds 1 核对计算'
    holder.state.client.json.mockResolvedValue({
      items: [],
      goal: { available: false, reason: '请配置目标工具后发布，也可以使用普通对话。' }
    })
    const wrapper = renderComposer()
    try {
      await wrapper.get('.composer-form').trigger('submit')
      await flushPromises()
      expect(holder.state.ensureSession).not.toHaveBeenCalled()
      expect(holder.state.submit).not.toHaveBeenCalled()
      expect(holder.state.draft).toBe('/goal --rounds 1 核对计算')
      expect(holder.state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('请配置目标工具') })
      )
      expect(
        holder.state.client.json.mock.calls.every(([path]) => path.startsWith('/chat/commands'))
      ).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['goal_revision_conflict', 'network_unknown'])(
    '目标命令按明确拒绝与未知结果处理原请求：%s',
    async (code) => {
      holder.state.sessionId = 's'
      holder.state.draft = '/goal pause'
      let writes = 0
      let reads = 0
      holder.state.client.json.mockImplementation(async (_path, method) => {
        if (method === 'POST' && ++writes === 1)
          throw new RequestError('未确认暂停', code === 'network_unknown' ? 0 : 409, code)
        return {
          goal: {
            revision: ++reads === 1 ? 7 : 9,
            state: method === 'POST' ? 'PAUSED' : 'ACTIVE',
            rounds_started: 0,
            max_rounds: 1
          }
        }
      })
      const wrapper = renderComposer()
      try {
        await wrapper.get('.composer-form').trigger('submit')
        await flushPromises()
        expect(writes).toBe(1)
        expect(holder.state.draft).toBe('/goal pause')
        await wrapper.get('.composer-form').trigger('submit')
        await flushPromises()
        const posts = holder.state.client.json.mock.calls.filter(
          ([, method]) => method === 'POST'
        ) as unknown as [string, string, { command_id: string; expected_revision: number }][]
        expect(posts).toHaveLength(2)
        expect(posts[0][2].expected_revision).toBe(7)
        if (code === 'network_unknown') expect(posts[1][2]).toEqual(posts[0][2])
        else {
          expect(posts[1][2].expected_revision).toBe(9)
          expect(posts[1][2].command_id).not.toBe(posts[0][2].command_id)
        }
        expect(holder.state.notice).toContain('已暂停')
      } finally {
        wrapper.unmount()
      }
    }
  )
  it('目标状态查询保留未知状态边界，顶部不铺目标正文', async () => {
    holder.state.sessionId = 's'
    holder.state.draft = '/goal status'
    holder.state.client.json.mockImplementation(async () => ({
      goal: {
        objective: '完整目标'.repeat(600),
        state: 'FUTURE_STATE',
        rounds_started: 2,
        max_rounds: 5
      }
    }))
    const wrapper = renderComposer()
    try {
      await wrapper.get('.composer-form').trigger('submit')
      await flushPromises()
      expect(holder.state.notice).toBe(
        '持续目标：状态待核实 · 已自动继续 2/5 轮。完整目标可在“会话工具”中查看。'
      )
      expect(holder.state.notice).not.toContain('完整目标完整目标')
      expect(holder.state.submit).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['/goal ' + '目'.repeat(8001), '/goal --rounds invalid ' + '目'.repeat(2200)])(
    '无效长目标仍由发送校验拒绝而不转换附件',
    async (text) => {
      holder.state.stagePastedText.mockReturnValue(true)
      const wrapper = renderComposer()
      try {
        const input = wrapper.get<HTMLTextAreaElement>('#message-input')
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => text } })
        input.element.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
        expect(holder.state.stagePastedText).not.toHaveBeenCalled()
        await input.setValue(text)
        await wrapper.get('.composer-form').trigger('submit')
        await flushPromises()
        expect(holder.state.fail).toHaveBeenCalledWith(expect.any(Error))
        expect(holder.state.fail).toHaveBeenCalledWith(
          expect.objectContaining({ message: expect.stringMatching(/8000|格式/) })
        )
        expect(holder.state.ensureSession).not.toHaveBeenCalled()
        expect(
          holder.state.client.json.mock.calls.some(([path]) => path === '/chat/goals/create')
        ).toBe(false)
        expect(holder.state.submit).not.toHaveBeenCalled()
        expect(holder.state.draft).toBe(text)
      } finally {
        wrapper.unmount()
      }
    }
  )
  it.each(['/unknown ', '/goalkeeper '])('未知斜杠前缀%s仍按普通长消息转换', async (prefix) => {
    holder.state.stagePastedText.mockReturnValue(true)
    const wrapper = renderComposer()
    try {
      const text = prefix + '普通消息'.repeat(600)
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => text } })
      wrapper.get('#message-input').element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(holder.state.stagePastedText).toHaveBeenCalledWith(text, 0, 0)
    } finally {
      wrapper.unmount()
    }
  })
  it('还原多种换行后同步 textarea 坐标，光标停在原文之后、已有后文之前', async () => {
    const raw = '第一行\r\n第二行\r第三行'
    holder.state.pastedTexts = [{ id: 'p', name: '粘贴文本.txt', text: raw, size: 40 }]
    holder.state.restorePastedText.mockImplementation(() => {
      holder.state.draft = `前文${raw}后文`
      holder.state.pastedTexts = []
      return 2 + raw.length
    })
    const wrapper = renderComposer()
    try {
      await wrapper.get('.draft-file-restore').trigger('click')
      await flushPromises()
      const input = wrapper.get('textarea').element as HTMLTextAreaElement
      expect(holder.state.draft).toBe('前文第一行\n第二行\n第三行后文')
      expect(input.value).toBe(holder.state.draft)
      expect(input.selectionStart).toBe(2 + raw.replace(/\r\n?/g, '\n').length)
      expect(input.selectionEnd).toBe(input.selectionStart)
    } finally {
      wrapper.unmount()
    }
  })
  it('长文本转换成功才阻止粘贴，并记录当时选区，保持已有草稿', async () => {
    const text = '长文本'.repeat(800)
    holder.state.draft = '前文选中内容后文'
    holder.state.stagePastedText.mockReturnValue(true)
    const wrapper = renderComposer()
    try {
      const input = wrapper.get('textarea')
      ;(input.element as HTMLTextAreaElement).setSelectionRange(2, 6)
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => text } })
      input.element.dispatchEvent(event)
      await flushPromises()
      expect(event.defaultPrevented).toBe(true)
      expect(holder.state.stagePastedText).toHaveBeenCalledWith(text, 2, 6)
      expect(holder.state.draft).toBe('前文选中内容后文')
      expect(holder.state.upload).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it('短文本或转换被限制拒绝时不阻止原生粘贴；补充模式不转换', async () => {
    const wrapper = renderComposer()
    try {
      const input = wrapper.get('textarea')
      for (const text of ['简短的正文', '很长的受限文本'.repeat(1000)]) {
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => text } })
        input.element.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
      }
      holder.state.stagePastedText.mockClear()
      holder.state.inputMode = 'supplement'
      await flushPromises()
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [], getData: () => '补充'.repeat(2000) }
      })
      input.element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(holder.state.stagePastedText).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
  it.each([false, true])(
    '运行中粘贴资料继续交给下一条草稿上传，不发送：image=%s',
    async (image) => {
      holder.state.active = true
      holder.state.draft = '下一条文字'
      const wrapper = renderComposer()
      try {
        const file = new File(['abc'], image ? 'clipboard.png' : 'clipboard.txt', {
          type: image ? 'image/png' : 'text/plain'
        })
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', {
          value: { files: [file], getData: () => '' }
        })
        wrapper.get('textarea').element.dispatchEvent(event)
        await flushPromises()
        expect(event.defaultPrevented).toBe(true)
        expect(holder.state.upload).toHaveBeenCalledExactlyOnceWith([file])
        expect(holder.state.submit).not.toHaveBeenCalled()
        expect(holder.state.draft).toBe('下一条文字')
      } finally {
        wrapper.unmount()
      }
    }
  )
  it('同时粘贴图片和短文本时上传图片并保留原生文本输入', async () => {
    const wrapper = renderComposer()
    try {
      const file = new File(['synthetic-image'], 'clipboard.png', { type: 'image/png' })
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [file], getData: () => '图片说明' }
      })
      wrapper.get('textarea').element.dispatchEvent(event)
      await flushPromises()
      expect(event.defaultPrevented).toBe(false)
      expect(holder.state.upload).toHaveBeenCalledWith([file])
      expect(holder.state.stagePastedText).toHaveBeenCalledWith('图片说明', 0, 0)
    } finally {
      wrapper.unmount()
    }
  })
  it('同时粘贴图片和长文本时保留文本附件并上传图片', async () => {
    holder.state.stagePastedText.mockReturnValue(true)
    const wrapper = renderComposer()
    try {
      const file = new File(['image'], 'clipboard.png', { type: 'image/png' })
      const text = '长文本'.repeat(800)
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [file], getData: () => text }
      })
      wrapper.get('textarea').element.dispatchEvent(event)
      await flushPromises()
      expect(event.defaultPrevented).toBe(true)
      expect(holder.state.stagePastedText).toHaveBeenCalledWith(text, 0, 0)
      expect(holder.state.upload).toHaveBeenCalledExactlyOnceWith([file])
    } finally {
      wrapper.unmount()
    }
  })
  it('文件卡片处于输入框之前，附件-only可发送，还原调用保存选区而非当前光标', async () => {
    holder.state.pastedTexts = [{ id: 'p', name: '粘贴文本.txt', text: '原文', size: 6 }]
    holder.state.restorePastedText.mockImplementation(() => {
      holder.state.draft = '原文'
      holder.state.pastedTexts = []
      return 2
    })
    const wrapper = renderComposer()
    try {
      const resources = wrapper.get('.draft-resources').element
      const input = wrapper.get('textarea').element as HTMLTextAreaElement
      expect(
        resources.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(wrapper.get('button[aria-label="发送消息"]').attributes('disabled')).toBeUndefined()
      await wrapper.get('.draft-file-restore').trigger('click')
      await flushPromises()
      expect(holder.state.restorePastedText).toHaveBeenCalledWith('p')
      expect(input.selectionStart).toBe(2)
      expect(input.selectionEnd).toBe(2)
      expect(document.activeElement).toBe(input)
    } finally {
      wrapper.unmount()
    }
  })

  it('只有引用时也允许发送，移除最后一条引用后恢复空消息保护', async () => {
    holder.state.references = [
      { label: '原回答', source: { kind: 'message', message_id: 'original', message_version: 1 } }
    ]
    const wrapper = renderComposer()
    try {
      const send = wrapper.get('button[aria-label="发送消息"]')
      expect(send.attributes('disabled')).toBeUndefined()
      await wrapper.get('form.composer-form').trigger('submit')
      await flushPromises()
      expect(holder.state.submit).toHaveBeenCalledTimes(1)
      await wrapper.get('button[aria-label="移除引用 原回答"]').trigger('click')
      expect(send.attributes('disabled')).toBeDefined()
    } finally {
      wrapper.unmount()
    }
  })
})

describe('流式滚动跟随', () => {
  it('加载旧消息时保持阅读位置，用户回到最新后不再执行旧位置补偿', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    holder.state.history.has_more = true
    let complete!: () => void
    holder.state.loadEarlier.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve
        })
    )
    const wrapper = mount(App, { global: { stubs: { TeamManager: true, WorkspaceStatus: true } } })
    try {
      await flushPromises()
      const timeline = wrapper.get('.timeline').element as HTMLElement
      let height = 1000,
        top = 100
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, get: () => 500 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = value
          }
        }
      })
      await wrapper.get('.timeline button').trigger('click')
      height = 1300
      complete()
      await flushPromises()
      expect(top).toBe(400)
      await wrapper.get('.timeline button').trigger('click')
      await wrapper.get('.latest-button').trigger('click')
      expect(top).toBe(1300)
      height = 1600
      complete()
      await flushPromises()
      expect(top).toBe(1300)
    } finally {
      wrapper.unmount()
    }
  })
  it('切换会话后旧分页结果不能移动新会话位置', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    holder.state.history.has_more = true
    let complete!: () => void
    holder.state.loadEarlier.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve
        })
    )
    const wrapper = mount(App, { global: { stubs: { TeamManager: true, WorkspaceStatus: true } } })
    try {
      await flushPromises()
      const timeline = wrapper.get('.timeline').element as HTMLElement
      let height = 1000,
        top = 100
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, get: () => 500 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = value
          }
        }
      })
      await wrapper.get('.timeline button').trigger('click')
      holder.state.sessionId = 'other'
      await flushPromises()
      height = 1600
      complete()
      await flushPromises()
      expect(top).toBe(100)
    } finally {
      wrapper.unmount()
    }
  })
  it('接近底部跟随递增正文，滚走后正文和异步布局均不能抢回位置', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    holder.state.history.messages = [
      {
        message_id: 'a',
        message_version: 1,
        role: 'assistant',
        content: '首段安全正文',
        phase: 'pending',
        state: 'streaming',
        root_run_id: 'r'
      }
    ]
    const wrapper = mount(App, { global: { stubs: { TeamManager: true, WorkspaceStatus: true } } })
    try {
      await flushPromises()
      const timeline = wrapper.get('.timeline').element as HTMLElement
      let height = 1000,
        top = 500
      const write = vi.fn((value: number) => {
        top = Math.min(value, height - 500)
      })
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, get: () => 500 },
        scrollTop: { configurable: true, get: () => top, set: write }
      })
      timeline.dispatchEvent(new Event('scroll'))
      height = 1300
      holder.state.history.messages = [
        {
          ...holder.state.history.messages[0]!,
          message_version: 2,
          content: '首段安全正文持续增加'
        }
      ]
      await flushPromises()
      expect(top).toBe(500)
      advanceFrames()
      expect(top).toBeGreaterThan(500)
      expect(top).toBeLessThan(800)
      // 自己写入引发的 scroll 不得误判为用户脱离底部。
      timeline.dispatchEvent(new Event('scroll'))
      advanceFrames(18)
      expect(top).toBe(800)
      top = 150
      timeline.dispatchEvent(new Event('scroll'))
      write.mockClear()
      height = 1600
      holder.state.history.messages = [
        {
          ...holder.state.history.messages[0]!,
          message_version: 3,
          content: '首段安全正文持续增加，用户正在阅读更早内容'
        }
      ]
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      await flushPromises()
      advanceFrames(20)
      expect(top).toBe(150)
      expect(write).not.toHaveBeenCalled()
      expect(wrapper.find('.latest-button').exists()).toBe(true)
      await wrapper.get('.latest-button').trigger('click')
      expect(top).toBe(1100)
      // 布局跟随已经排队，但用户在 nextTick 前滚离底部时必须撤销该次移动。
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      top = 200
      timeline.dispatchEvent(new Event('scroll'))
      write.mockClear()
      await flushPromises()
      advanceFrames(20)
      expect(write).not.toHaveBeenCalled()
      expect(top).toBe(200)
    } finally {
      wrapper.unmount()
    }
    expect(animationFrames.size).toBe(0)
  })
  it('用户在底部附近上滚也立即暂停，布局回调和键盘不能抢回阅读位置', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    const wrapper = mount(App, { global: { stubs: { TeamManager: true, WorkspaceStatus: true } } })
    try {
      await flushPromises()
      const timeline = wrapper.get('.timeline').element as HTMLElement
      let height = 1000,
        top = 500
      const write = vi.fn((value: number) => {
        top = Math.min(value, height - 500)
      })
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, get: () => 500 },
        scrollTop: { configurable: true, get: () => top, set: write }
      })
      advanceFrames(2)
      height = 1040
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      await flushPromises()
      expect(animationFrames.size).toBe(1)
      timeline.dispatchEvent(new WheelEvent('wheel', { deltaY: -20 }))
      top = 480
      timeline.dispatchEvent(new Event('scroll'))
      write.mockClear()
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      await flushPromises()
      advanceFrames(20)
      expect(top).toBe(480)
      expect(write).not.toHaveBeenCalled()
      expect(wrapper.find('.latest-button').exists()).toBe(true)
      await wrapper.get('.latest-button').trigger('click')
      expect(top).toBe(540)
      timeline.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }))
      height = 1080
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      await flushPromises()
      advanceFrames(20)
      expect(top).toBe(540)
      expect(wrapper.find('.latest-button').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })
  it('减少动态效果时直接贴底，销毁或切换会话取消上一帧', async () => {
    motionPreference.matches = true
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    const wrapper = mount(App, { global: { stubs: { TeamManager: true, WorkspaceStatus: true } } })
    try {
      await flushPromises()
      const timeline = wrapper.get('.timeline').element as HTMLElement
      let top = 500
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => 1300 },
        clientHeight: { configurable: true, get: () => 500 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = value
          }
        }
      })
      advanceFrames()
      expect(top).toBe(800)
      expect(animationFrames.size).toBe(0)
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      await flushPromises()
      expect(animationFrames.size).toBe(1)
      holder.state.sessionId = 'another'
      await flushPromises()
      expect(animationFrames.size).toBe(0)
      resizeCallbacks.get(wrapper.get('.timeline-content').element)?.()
      await flushPromises()
      expect(animationFrames.size).toBe(1)
    } finally {
      wrapper.unmount()
    }
    expect(animationFrames.size).toBe(0)
  })
  it('缩放导致物理滚动上限带小数时停止动画，不在底部持续申请帧', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    const wrapper = mount(App, { global: { stubs: { TeamManager: true, WorkspaceStatus: true } } })
    try {
      await flushPromises()
      const timeline = wrapper.get('.timeline').element as HTMLElement
      let top = 500
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => 1300 },
        clientHeight: { configurable: true, get: () => 500 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = Math.min(799.25, value)
          }
        }
      })
      advanceFrames(20)
      expect(top).toBe(799.25)
      expect(animationFrames.size).toBe(0)
    } finally {
      wrapper.unmount()
    }
  })
})
describe('会话输入控件', () => {
  it('查询原补充期间禁用重试入口', async () => {
    holder.state.pendingSteering = { session_id: 's', run_id: 'r', command_id: 'c', text: '补充' }
    holder.state.steeringLoading = true
    const wrapper = mount(App, { global: { stubs: { TeamManager: true } } })
    try {
      await flushPromises()
      expect(
        wrapper
          .findAll('button')
          .find((button) => button.text() === '重试原补充')!
          .attributes('disabled')
      ).toBeDefined()
    } finally {
      wrapper.unmount()
    }
  })
  it('正常提交不显示未知结果警告，失败后才显示恢复与原请求重试', async () => {
    holder.state.pendingInput = {
      session_id: 's',
      client_message_id: 'input',
      content: [],
      context: { end_user_id: 'u' }
    }
    holder.state.sending = true
    const wrapper = mount(App, { global: { stubs: { TeamManager: true } } })
    try {
      await flushPromises()
      expect(wrapper.text()).not.toContain('上次提交结果尚未确认')
      holder.state.sending = false
      await flushPromises()
      expect(wrapper.text()).toContain('上次提交结果尚未确认')
      holder.state.loading = true
      await flushPromises()
      for (const label of ['恢复观察', '重试原请求'])
        expect(
          wrapper
            .findAll('button')
            .find((button) => button.text() === label)!
            .attributes('disabled')
        ).toBeDefined()
      holder.state.loading = false
      await flushPromises()
      await wrapper
        .findAll('button')
        .find((button) => button.text() === '恢复观察')!
        .trigger('click')
      expect(holder.state.reconnect).toHaveBeenCalledOnce()
      await wrapper
        .findAll('button')
        .find((button) => button.text() === '重试原请求')!
        .trigger('click')
      expect(holder.state.submit).toHaveBeenCalledWith(undefined, true)
    } finally {
      wrapper.unmount()
    }
  })
  it('工作区摘要在切换会话和运行完结后刷新，运行中的变化不持续请求', async () => {
    holder.state.sessionId = 'session-a'
    holder.state.client.json.mockImplementation(async (path: string) =>
      path.startsWith('/chat/sessions/workspace?')
        ? {
            workspaces: [
              {
                sessionId: holder.state.sessionId,
                isChild: false,
                status: {
                  workspaceId: 'private-workspace',
                  revision: 1,
                  backupRevision: 0,
                  localAvailable: true,
                  phase: 'ready',
                  backupError: null,
                  lastBackupAt: null
                }
              }
            ]
          }
        : { items: [] }
    )
    const wrapper = mount(App, {
      global: {
        stubs: {
          TeamManager: true,
          ConversationTools: true,
          ArtifactPanel: true,
          BrowserDevices: true
        }
      }
    })
    try {
      await flushPromises()
      expect(wrapper.getComponent(WorkspaceStatus).text()).toContain('已保存修订 1')
      const statusCalls = () =>
        holder.state.client.json.mock.calls.filter(([path]) =>
          path.startsWith('/chat/sessions/workspace?')
        )
      expect(statusCalls()).toHaveLength(1)
      Object.assign(holder.state.runStates, { run: 'running' })
      await flushPromises()
      expect(statusCalls()).toHaveLength(1)
      Object.assign(holder.state.runStates, { run: 'completed' })
      await flushPromises()
      expect(statusCalls()).toHaveLength(2)
      Object.assign(holder.state.runStates, { run: 'terminated' })
      await flushPromises()
      expect(statusCalls()).toHaveLength(3)
      holder.state.sessionId = 'session-b'
      await flushPromises()
      expect(statusCalls()).toHaveLength(4)
      expect(statusCalls().at(-1)![0]).toContain('sessionId=session-b')
    } finally {
      wrapper.unmount()
    }
  })
  it('工作流选项将原恢复身份和可读回复一起交给会话发送', async () => {
    holder.state.sessionId = 's'
    holder.state.target = 'agent:a'
    holder.state.history.pending_interactions = [
      {
        execution_id: 'r',
        run_revision: '6',
        interaction_type: 'workflow_input',
        tool_wait: { action_id: 'a', generation: '1' },
        suspend_ref: 'wait:4',
        workflow_execution_id: 'workflow',
        execution_revision: '4',
        resume_action_key: 'wait:4',
        card: { type: 'select', actions: [{ id: 'card', label: '查看卡片' }] }
      }
    ]
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    try {
      await flushPromises()
      await wrapper.getComponent(PendingForm).get('.actions button').trigger('click')
      await flushPromises()
      expect(holder.state.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          execution_id: 'r',
          workflow_input: expect.objectContaining({ action_key: 'wait:4' })
        }),
        false,
        '已选择：查看卡片'
      )
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['tool_input', 'plan_review'] as const)(
    '历史读取期间%s待办禁提交，读取后保留草稿并恢复',
    async (kind) => {
      holder.state.sessionId = 's'
      holder.state.target = 'agent:a'
      const pending: Pending = {
        execution_id: 'run',
        run_revision: '2',
        checkpoint_revision: '3',
        interaction_type: kind,
        ...(kind === 'tool_input'
          ? {
              tool_wait: { action_id: 'action', generation: '1' },
              card: {
                type: 'tool_input',
                title: '补充信息',
                requests: [
                  {
                    id: 'request',
                    message: '填写参数',
                    requested_schema: { type: 'object', properties: { value: { type: 'string' } } }
                  }
                ]
              }
            }
          : {
              action_id: 'action',
              invocation_id: 'invocation',
              pending_id: 'pending',
              wake_id: 'wake',
              wait_revision: '4',
              card: { title: '资料处理计划', plan: '先提取重点，再整理报告。' }
            })
      }
      holder.state.history.pending_interactions = [pending]
      const wrapper = mount(App, {
        attachTo: document.body,
        global: { stubs: { TeamManager: true } }
      })
      try {
        await flushPromises()
        const form = wrapper.getComponent(PendingForm)
        const input = form.get(kind === 'tool_input' ? 'input' : 'textarea')
        await input.setValue('读取前填写的内容')
        holder.state.loading = true
        holder.state.locked = true
        await flushPromises()
        expect(form.props('disabled')).toBe(true)
        const submit = form.get<HTMLButtonElement>('button[type="submit"]')
        expect(submit.element.disabled).toBe(true)
        await form.get('form').trigger('submit')
        await flushPromises()
        expect(holder.state.submit).not.toHaveBeenCalled()
        expect((input.element as HTMLInputElement).value).toBe('读取前填写的内容')
        holder.state.loading = false
        holder.state.locked = false
        await flushPromises()
        expect(form.props('disabled')).toBe(false)
        expect(submit.element.disabled).toBe(false)
        expect((input.element as HTMLInputElement).value).toBe('读取前填写的内容')
        await form.get('form').trigger('submit')
        await flushPromises()
        expect(holder.state.submit).toHaveBeenCalledOnce()
        const payload = holder.state.submit.mock.calls[0]![0]
        if (kind === 'tool_input')
          expect(payload.tool_input.responses.request.result.canonical_json).toBe(
            '{"action":"accept","content":{"value":"读取前填写的内容"}}'
          )
        else
          expect(payload.plan_review).toEqual({ decision: 'approve', feedback: '读取前填写的内容' })
      } finally {
        wrapper.unmount()
      }
    }
  )
  it('两个待办分别显示且允许新消息，停止按钮只指向所属执行', async () => {
    holder.state.target = 'agent:a'
    holder.state.history.pending_interactions = ['first', 'second'].map((id) => ({
      execution_id: id,
      run_revision: 2,
      checkpoint_revision: 2,
      pending_ref: id,
      question: `确认 ${id}`
    }))
    const wrapper = mount(App, { global: { stubs: { TeamManager: true } } })
    await flushPromises()
    expect(wrapper.text()).toContain('确认 first')
    expect(wrapper.text()).toContain('确认 second')
    expect(wrapper.get('#message-input').attributes('disabled')).toBeUndefined()
    const stops = wrapper.findAll('button[aria-label="停止此等待任务"]')
    expect(stops).toHaveLength(2)
    await stops[0]!.trigger('click')
    expect(holder.state.cancel).toHaveBeenCalledWith('first')
    wrapper.unmount()
  })
  it('同一运行的不同工具等待使用各自表单，同一等待刷新保留草稿', async () => {
    holder.state.sessionId = 'session'
    const wait = (action: string, field: string): Pending => ({
      execution_id: 'run',
      run_revision: '2',
      interaction_type: 'tool_input',
      tool_wait: { action_id: action, generation: '1' },
      card: {
        type: 'tool_input',
        title: '补充信息',
        requests: [
          {
            id: 'request',
            message: '填写参数',
            requested_schema: { type: 'object', properties: { [field]: { type: 'string' } } }
          }
        ]
      }
    })
    holder.state.history.pending_interactions = [wait('action-a', 'first')]
    const wrapper = mount(App, { global: { stubs: { TeamManager: true } } })
    try {
      await flushPromises()
      await wrapper.getComponent(PendingForm).get('input').setValue('上一动作草稿')
      holder.state.history.pending_interactions = [
        { ...wait('action-a', 'first'), run_revision: '3' }
      ]
      await flushPromises()
      expect(wrapper.getComponent(PendingForm).get<HTMLInputElement>('input').element.value).toBe(
        '上一动作草稿'
      )
      holder.state.history.pending_interactions = [wait('action-b', 'second')]
      await flushPromises()
      const form = wrapper.getComponent(PendingForm)
      expect(form.get<HTMLInputElement>('input').element.value).toBe('')
      await form.get('input').setValue('新动作内容')
      await form.get('form').trigger('submit')
      await flushPromises()
      expect(holder.state.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          tool_input: expect.objectContaining({
            wait: { action_id: 'action-b', generation: '1' },
            responses: expect.objectContaining({
              request: expect.objectContaining({
                result: expect.objectContaining({
                  canonical_json: '{"action":"accept","content":{"second":"新动作内容"}}'
                })
              })
            })
          })
        }),
        false,
        undefined
      )
    } finally {
      wrapper.unmount()
    }
  })
  it('仅隐藏同一执行已经在正文中展示的问题，不吞掉其他执行的同名提问', async () => {
    holder.state.target = 'agent:a'
    holder.state.history.pending_interactions = ['first', 'second'].map((id) => ({
      execution_id: id,
      run_revision: 2,
      checkpoint_revision: 2,
      question: '希望如何处理附件？'
    }))
    holder.state.history.messages = [
      {
        message_id: 'question',
        message_version: 1,
        run_id: 'first',
        role: 'assistant',
        content: '希望如何处理附件？'
      }
    ]
    const wrapper = mount(App, { global: { stubs: { TeamManager: true } } })
    try {
      await flushPromises()
      const forms = wrapper.findAllComponents(PendingForm)
      expect(forms[0]!.props('questionDisplayed')).toBe(true)
      expect(forms[1]!.props('questionDisplayed')).toBe(false)
      expect(forms[0]!.find('.pending-question').exists()).toBe(false)
      expect(forms[1]!.get('.pending-question').text()).toBe('希望如何处理附件？')
    } finally {
      wrapper.unmount()
    }
  })
  it.each(['loading', 'sending', 'pendingInput'] as const)(
    '历史导航只放行可取消读取：%s',
    async (operation) => {
      holder.state.sessions = [{ session_id: 'next', summary: '下一段会话', message_count: 1 }]
      holder.state.locked = true
      holder.state.loading = true
      if (operation === 'sending') holder.state.sending = true
      if (operation === 'pendingInput')
        holder.state.pendingInput = {
          session_id: 's',
          client_message_id: 'input',
          content: [{ type: 'text', text: '未知结果' }],
          context: { end_user_id: 'u' }
        }
      const wrapper = mount(App, {
        attachTo: document.body,
        global: { stubs: { TeamManager: true } }
      })
      holder.state.target = 'agent:a'
      await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
      await flushPromises()
      const button = document.querySelector<HTMLButtonElement>('.sessions button')!
      expect(button.disabled).toBe(operation !== 'loading')
      // 直接触发原生 click 同时覆盖 navigate 的处理器边界，而不只检查 disabled 展示。
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flushPromises()
      if (operation === 'loading') expect(holder.state.openSession).toHaveBeenCalledWith('next')
      else expect(holder.state.openSession).not.toHaveBeenCalled()
      wrapper.unmount()
    }
  )

  it('点击当前会话不丢弃草稿或重新读取，切换其他会话仍需确认', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 'current'
    holder.state.draft = '未发送的内容'
    holder.state.sessions = [
      { session_id: 'current', title: '当前会话', message_count: 1 },
      { session_id: 'other', title: '其他会话', message_count: 1 }
    ]
    const confirm = vi.spyOn(ChatMessageBox, 'confirm').mockRejectedValue('cancel')
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    try {
      await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
      await wrapper.findAll('.sessions button')[0]!.trigger('click')
      await flushPromises()
      expect(confirm).not.toHaveBeenCalled()
      expect(holder.state.openSession).not.toHaveBeenCalled()
      expect(holder.state.draft).toBe('未发送的内容')
      await wrapper.findAll('.sessions button')[1]!.trigger('click')
      await flushPromises()
      expect(confirm).toHaveBeenCalledOnce()
      expect(holder.state.openSession).not.toHaveBeenCalled()
      expect(holder.state.draft).toBe('未发送的内容')
    } finally {
      confirm.mockRestore()
      wrapper.unmount()
    }
  })

  it('实际组件命中发送区、长历史标题及命令滚动样式', async () => {
    holder.state.sessions = [
      { session_id: 's', title: '很长的历史会话标题'.repeat(30), message_count: 12 }
    ]
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    await flushPromises()
    expect(getComputedStyle(wrapper.get('.composer-actions').element).display).toBe('contents')
    await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
    await flushPromises()
    const title = wrapper.get('.sessions .chat-button > span')
    expect(getComputedStyle(title.element).textOverflow).toBe('ellipsis')
    await wrapper.get('textarea').setValue('/')
    await flushPromises()
    const menu = document.querySelector<HTMLElement>('.command-menu')!
    expect(menu).not.toBeNull()
    expect(getComputedStyle(menu).maxHeight).toBe('230px')
    expect(getComputedStyle(menu).overflow).toBe('auto')
    expect(wrapper.get('#message-input').attributes('aria-expanded')).toBeUndefined()
    expect(wrapper.get('#message-input').attributes('aria-controls')).toBe('command-options')
    const option = menu.querySelector<HTMLElement>('.chat-button')!
    expect(getComputedStyle(option).height).toBe('auto')
    expect(getComputedStyle(option).whiteSpace).toBe('normal')
    wrapper.unmount()
  })

  it('键盘切换命令时让当前选项进入可见范围', async () => {
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    await flushPromises()
    const input = wrapper.get('#message-input')
    await input.setValue('/')
    await flushPromises()
    const option = document.getElementById('command-option-1')!
    option.scrollIntoView = vi.fn()
    await input.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(input.attributes('aria-activedescendant')).toBe('command-option-1')
    expect(option.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    wrapper.unmount()
  })

  it('选择对话对象时可按角色说明筛选并用键盘选中', async () => {
    Object.assign(holder.state.agents[0]!, { role_description: '负责订单查询' })
    holder.state.agents.push({ id: 'b', name: '报告助手' })
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
    await flushPromises()
    await wrapper.get('.target-picker [role="combobox"]').trigger('click')
    await flushPromises()
    const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索选项"]')!
    search.value = '订单查询'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    const active = document.getElementById(search.getAttribute('aria-activedescendant')!)!
    expect(active.textContent).toContain('助手')
    expect(active.textContent).toContain('负责订单查询')
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(holder.state.changeTarget).toHaveBeenCalledWith('agent:a')
    wrapper.unmount()
  })
  it('历史搜索使用稳定的首条消息标题而非画像摘要或列表序号', async () => {
    holder.state.sessions = [
      { session_id: 'a', title: '预约复查', summary: '用户画像', message_count: 2 },
      { session_id: 'b', title: null, message_count: 1 }
    ]
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.sessions').text()).toContain('预约复查')
    expect(wrapper.get('.sessions').text()).toContain('无文字或空会话')
    await wrapper.get('[aria-label="搜索会话"]').setValue('复查')
    expect(wrapper.get('.sessions').text()).toContain('预约复查')
    expect(wrapper.get('.sessions').text()).not.toContain('无文字或空会话')
    await wrapper.get('[aria-label="搜索会话"]').setValue('用户画像')
    expect(wrapper.get('.sessions').text()).toContain('没有匹配的会话')
    wrapper.unmount()
  })

  it('停用团队仍可从对话对象中选择以查看历史', async () => {
    holder.state.teams = [
      {
        id: 'team-disabled',
        revision: 1,
        name: '历史团队',
        description: '',
        status: 'disabled',
        primary_agent_id: 'a',
        members: [{ agent_id: 'a' }]
      }
    ]
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
    await flushPromises()
    await wrapper.get('.target-picker [role="combobox"]').trigger('click')
    await flushPromises()
    const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索选项"]')!
    search.value = '历史团队'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    const active = document.getElementById(search.getAttribute('aria-activedescendant')!)!
    expect(active.textContent).toContain('历史团队（已停用）')
    expect(active.getAttribute('aria-disabled')).not.toBe('true')
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(holder.state.changeTarget).toHaveBeenCalledWith('team:team-disabled')
    wrapper.unmount()
  })

  it.each([true, false])('重载恢复停用团队的原会话并只读，目录包含会话：%s', async (listed) => {
    const connectedClient = holder.state.client
    Object.assign(holder.state, { client: undefined })
    holder.state.teams = [
      {
        id: 'team-disabled',
        revision: 1,
        name: '历史团队',
        description: '',
        status: 'disabled',
        primary_agent_id: 'a',
        members: [{ agent_id: 'a' }]
      }
    ]
    holder.state.sessions = listed ? [{ session_id: 'original-session', message_count: 2 }] : []
    holder.state.connect.mockImplementation(async (_address, _credentials, _name, saved) => {
      holder.state.client = connectedClient
      holder.state.target = saved!.target
      holder.state.sessionId = saved!.session!
    })
    sessionStorage.setItem(
      'skillforge.chat.connection',
      JSON.stringify({
        address: 'http://localhost',
        mode: 'token',
        token: 'test',
        name: '测试'
      })
    )
    sessionStorage.setItem(
      'skillforge.chat.selection',
      JSON.stringify({
        clientRef: 'c',
        target: 'team:team-disabled',
        session: 'original-session'
      })
    )
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true, ConversationTools: true } }
    })
    await flushPromises()
    expect(holder.state.connect.mock.lastCall?.[3]).toEqual({
      clientRef: 'c',
      target: 'team:team-disabled',
      session: 'original-session'
    })
    expect(holder.state.sessionId).toBe('original-session')
    expect(wrapper.text()).toContain('当前团队已停用，仅可查看历史')
    expect(wrapper.get('button[aria-label="发送消息"]').attributes('disabled')).toBeDefined()
    expect(wrapper.findComponent(WorkspaceStatus).exists()).toBe(false)
    for (const label of ['任务', '成果'])
      expect(
        wrapper
          .findAll('button')
          .find((button) => button.text() === label)!
          .attributes('disabled')
      ).toBeDefined()
    expect(holder.state.notice).toBe('')
    wrapper.unmount()
  })

  it.each(['', null, 42])('刷新时不以无效的持久会话标识 %s 发起读取', async (session) => {
    Object.assign(holder.state, { client: undefined })
    sessionStorage.setItem(
      'skillforge.chat.connection',
      JSON.stringify({ address: 'http://localhost', mode: 'token', token: 'test', name: '测试' })
    )
    sessionStorage.setItem(
      'skillforge.chat.selection',
      JSON.stringify({ clientRef: 'c', target: 'agent:a', session })
    )
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true, ConversationTools: true } }
    })
    await flushPromises()
    expect(holder.state.connect.mock.lastCall?.[3]).toEqual({
      clientRef: 'c',
      target: 'agent:a',
      session: undefined
    })
    expect(holder.state.ensureSession).not.toHaveBeenCalled()
    expect(holder.state.submit).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('停用当前团队保留会话和草稿，禁发并在重新发布后恢复', async () => {
    const team: Team = {
      id: 'team-1',
      revision: 1,
      name: '咨询团队',
      description: '',
      status: 'enabled',
      primary_agent_id: 'a',
      members: [{ agent_id: 'a' }]
    }
    holder.state.target = 'team:team-1'
    holder.state.sessionId = 'existing-session'
    holder.state.teams = [team]
    holder.state.draft = '尚未提交的内容'
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true, ConversationTools: true } }
    })
    wrapper.getComponent(TeamManager).vm.$emit('saved', { ...team, status: 'disabled' })
    await flushPromises()
    await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
    await flushPromises()
    expect(holder.state.changeTarget).not.toHaveBeenCalled()
    expect(holder.state.target).toBe('team:team-1')
    expect(holder.state.sessionId).toBe('existing-session')
    expect(holder.state.draft).toBe('尚未提交的内容')
    expect(holder.state.notice).toBe('')
    expect(wrapper.text()).toContain('当前团队已停用，仅可查看历史')
    expect(wrapper.get('#message-input').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input[aria-label="选择文件"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('button[aria-label="发送消息"]').attributes('disabled')).toBeDefined()
    await wrapper.get('#message-input').trigger('keydown', { key: 'Enter' })
    expect(holder.state.submit).not.toHaveBeenCalled()
    expect(
      wrapper
        .findAll('button')
        .find((item) => item.text().includes('新对话'))!
        .attributes('disabled')
    ).toBeDefined()
    wrapper.getComponent(TeamManager).vm.$emit('saved', { ...team, status: 'published' })
    await flushPromises()
    expect(wrapper.text()).not.toContain('当前团队已停用，仅可查看历史')
    expect(wrapper.get('button[aria-label="发送消息"]').attributes('disabled')).toBeUndefined()
    expect(holder.state.notice).toBe('')
    expect(wrapper.findComponent(WorkspaceStatus).exists()).toBe(true)
    expect(holder.state.refreshArtifacts).toHaveBeenCalledOnce()
    expect(holder.state.sessionId).toBe('existing-session')
    expect(holder.state.draft).toBe('尚未提交的内容')
    wrapper.unmount()
  })

  it('新会话与断开连接保留被取消放弃的草稿', async () => {
    const confirm = vi.spyOn(ChatMessageBox, 'confirm').mockRejectedValue('cancel')
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    holder.state.draft = '尚未发送'
    await flushPromises()
    await wrapper.get('[aria-label="打开会话导航"]').trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('新对话'))!
      .trigger('click')
    await flushPromises()
    expect(holder.state.newSession).not.toHaveBeenCalled()
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '断开连接')!
      .trigger('click')
    await flushPromises()
    expect(holder.state.disconnect).not.toHaveBeenCalled()
    expect(holder.state.draft).toBe('尚未发送')
    expect(confirm).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
  it('输入法确认和 Shift Enter 不发送，普通 Enter 提交', async () => {
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    await flushPromises()
    const input = wrapper.get('textarea')
    await input.setValue('测试输入')
    await input.trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
    await input.trigger('keydown', { key: 'Enter', ctrlKey: true, keyCode: 229 })
    await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    await flushPromises()
    expect(holder.state.submit).not.toHaveBeenCalled()
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(holder.state.submit).toHaveBeenCalledOnce()
    expect(input.attributes('aria-describedby')).toBe('composer-help')
    wrapper.unmount()
  })

  it('命令上下键选择、Enter 填写以及 Escape 隐藏，不提前发送', async () => {
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    await flushPromises()
    const input = wrapper.get('textarea')
    await input.setValue('/')
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(holder.state.draft).toBe('/goal ')
    expect(holder.state.submit).not.toHaveBeenCalled()
    await input.setValue('/')
    await input.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(
      wrapper
        .findAllComponents(ChatPopover)
        .find((popover) => popover.props('placement') === 'top-start')
        ?.props('visible')
    ).toBe(false)
    wrapper.unmount()
  })
  it('一次选择的多份附件合并交给签名上传方法', async () => {
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true } }
    })
    holder.state.target = 'agent:a'
    await flushPromises()
    const upload = wrapper.findAllComponents(ChatUpload)[0]!
    const first = Object.assign(new File(['1'], 'one.txt'), { uid: 1 }),
      second = Object.assign(new File(['2'], 'two.txt'), { uid: 2 })
    const input = upload.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [first, second], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(holder.state.upload).toHaveBeenCalledTimes(1)
    expect(holder.state.upload).toHaveBeenCalledWith([first, second])
    wrapper.unmount()
  })
  it('同一次选择的图片和文档作为一个批次上传', async () => {
    const wrapper = mount(App, {
      global: { stubs: { TeamManager: true, ArtifactPanel: true, BrowserDevices: true } }
    })
    holder.state.target = 'agent:a'
    await flushPromises()
    expect(wrapper.findAllComponents(ChatUpload)).toHaveLength(1)
    const input = wrapper.getComponent(ChatUpload).get('input[type="file"]')
    const document = Object.assign(new File(['report'], 'report.txt', { type: 'text/plain' }), {
      uid: 1
    })
    const image = Object.assign(new File(['pixels'], 'photo.png', { type: 'image/png' }), {
      uid: 2
    })
    Object.defineProperty(input.element, 'files', { value: [document, image], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(holder.state.upload).toHaveBeenCalledOnce()
    expect(holder.state.upload).toHaveBeenCalledWith([document, image])
    wrapper.unmount()
  })
  it('运行中补充和下一条草稿独立，Enter 只提交补充', async () => {
    holder.state.target = 'agent:a'
    holder.state.active = true
    holder.state.canSteer = true
    holder.state.inputMode = 'supplement'
    holder.state.draft = '下一条消息'
    const wrapper = mount(App, {
      global: { stubs: { TeamManager: true, ArtifactPanel: true, BrowserDevices: true } }
    })
    await wrapper.get('textarea').setValue('补充要求')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(holder.state.submitSupplement).toHaveBeenCalledOnce()
    expect(holder.state.submit).not.toHaveBeenCalled()
    expect(holder.state.draft).toBe('下一条消息')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '下一条草稿')!
      .trigger('click')
    // 输入模式切换会连续调度 textarea 尺寸计算，等组件更新静止后再卸载。
    await flushPromises()
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('下一条消息')
    wrapper.unmount()
  })
  it('仅结束运行的未消费补充可加入已有草稿，且不重发原请求', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 's'
    holder.state.draft = '原有草稿'
    holder.state.runStates = { run: 'running' }
    holder.state.steering = {
      run_id: 'run',
      accepting: false,
      items: [
        { command_id: 'pending', text: '保留原订单号', status: 'PENDING' },
        { command_id: 'included', text: '核对原门店', status: 'INCLUDED' },
        { command_id: 'consumed', text: '已处理补充', status: 'CONSUMED' }
      ]
    }
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { stubs: { TeamManager: true, ArtifactPanel: true, BrowserDevices: true } }
    })
    try {
      const status = wrapper.get('[aria-label="本轮补充状态"]')
      const recovery = () =>
        status.findAll('button').filter((button) => button.text() === '加入下一条草稿')
      expect(recovery()).toHaveLength(0)
      holder.state.runStates.run = 'cancelled'
      await flushPromises()
      expect(status.text()).toContain('本轮已结束，未纳入请求')
      expect(status.text()).toContain('本轮已结束，消费未确认')
      expect(recovery()).toHaveLength(2)
      await recovery()[0]!.trigger('click')
      expect(holder.state.draft).toBe('原有草稿\n\n保留原订单号')
      expect(recovery()[0]!.attributes('disabled')).toBeDefined()
      expect(holder.state.submit).not.toHaveBeenCalled()
      expect(holder.state.submitSupplement).not.toHaveBeenCalled()
      expect(holder.state.steering.items[0]?.status).toBe('PENDING')
    } finally {
      wrapper.unmount()
    }
  })
  it('历史补充只查询所选运行，等待期间隐藏上一轮结果', async () => {
    holder.state.target = 'agent:a'
    holder.state.sessionId = 's'
    holder.state.runStates = { old: 'cancelled', previous: 'completed' }
    holder.state.steering = {
      run_id: 'previous',
      accepting: false,
      items: [{ command_id: 'prev-input', text: '另一轮补充', status: 'PENDING' }]
    }
    let finish!: () => void
    holder.state.refreshSteering.mockImplementationOnce(async () => {
      holder.state.steeringLoading = true
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      holder.state.steering = { run_id: 'old', accepting: false, items: [] }
      holder.state.steeringLoading = false
    })
    const wrapper = mount(App, {
      global: { stubs: { TeamManager: true, ArtifactPanel: true, BrowserDevices: true } }
    })
    try {
      const timeline = wrapper.getComponent(ConversationTimeline)
      timeline.vm.$emit('steering-history', 'old')
      await flushPromises()
      expect(holder.state.refreshSteering).toHaveBeenCalledExactlyOnceWith('old')
      expect(wrapper.text()).toContain('正在读取本轮补充')
      expect(wrapper.text()).not.toContain('另一轮补充')
      finish()
      await flushPromises()
      expect(wrapper.text()).toContain('本轮没有补充记录')
      expect(holder.state.submit).not.toHaveBeenCalled()
      expect(holder.state.submitSupplement).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})

describe('浏览器离开保护', () => {
  it('未发送正文和补充草稿在刷新前确认，清空和卸载后释放保护', async () => {
    const wrapper = mount(App, {
      global: {
        stubs: {
          TeamManager: true,
          WorkspaceStatus: true,
          BrowserDevices: true,
          ArtifactPanel: true
        }
      }
    })
    const protectedByBrowser = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(protectedByBrowser()).toBe(false)
    holder.state.draft = '尚未发送的正文'
    await flushPromises()
    expect(protectedByBrowser()).toBe(true)
    holder.state.draft = ''
    holder.state.supplementDraft = '尚未发送的补充'
    await flushPromises()
    expect(protectedByBrowser()).toBe(true)
    holder.state.supplementDraft = ''
    await flushPromises()
    expect(protectedByBrowser()).toBe(false)
    holder.state.draft = '卸载前的草稿'
    await flushPromises()
    wrapper.unmount()
    expect(protectedByBrowser()).toBe(false)
  })
})
