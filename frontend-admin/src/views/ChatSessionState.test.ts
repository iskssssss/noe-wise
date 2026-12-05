import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElSelect, ElInput, ElInputNumber, ElFormItem } from 'element-plus'
import ChatPage from './ChatPage.vue'
import type { HITLCard, RuntimePendingInteraction } from '../api'
vi.mock('../stores/auth', () => ({
  useAuthStore: () => ({
    identityVersion: 1,
    user: {
      tenant_id: '1',
      sub: 'member-1',
      permissions: [
        'foundation.sessions.read',
        'foundation.sessions.create',
        'foundation.sessions.cancel',
        'foundation.sessions.run',
        'foundation.agents.read',
        'foundation.teams.read'
      ]
    }
  })
}))
import ToolInputForm from '../components/ToolInputForm.vue'
import { HttpClientError } from '@skillforge/shared/utils/http'
import { confirmPageLeave } from '@skillforge/shared/admin/leave'
const mocks = vi.hoisted(() => ({
  detail: vi.fn(),
  close: vi.fn(),
  cancelRun: vi.fn(),
  runStatus: vi.fn(),
  sessions: vi.fn(),
  history: vi.fn(),
  observe: vi.fn(),
  confirm: vi.fn(),
  submit: vi.fn(),
  budget: vi.fn(),
  artifacts: vi.fn(),
  downloadTicket: vi.fn(),
  previewTicket: vi.fn(),
  goals: vi.fn(),
  collaboration: vi.fn(),
  createGoal: vi.fn(),
  pauseGoal: vi.fn()
}))
vi.mock('../api', () => ({
  api: {
    chat: {
      endUsers: async () => [],
      sessions: mocks.sessions,
      sessionDetail: mocks.detail,
      closeSession: mocks.close,
      cancelRun: mocks.cancelRun,
      runStatus: mocks.runStatus,
      history: mocks.history,
      observeSession: mocks.observe,
      submit: mocks.submit,
      runBudget: mocks.budget,
      createGoal: mocks.createGoal,
      pauseGoal: mocks.pauseGoal,
      goals: mocks.goals,
      artifacts: mocks.artifacts,
      downloadTicket: mocks.downloadTicket,
      previewTicket: mocks.previewTicket,
      collaboration: mocks.collaboration
    },
    agents: { trialTargets: async () => [] },
    teams: { list: async () => [] }
  }
}))
vi.mock('@skillforge/shared/feedback', async (original) => ({
  ...(await original<typeof import('@skillforge/shared/feedback')>()),
  confirm: mocks.confirm
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn()
}))
vi.mock('../components/TeamDebugPanel.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@skillforge/shared/components/MarkdownContent.vue', () => ({
  default: { props: ['content'], template: '<div>{{ content }}</div>' }
}))
let wrapper: ReturnType<typeof mount>
const history = (id: string) => ({
  session_id: id,
  messages: [{ message_id: id, role: 'assistant', content: id + '消息' }],
  pending_interactions: [],
  has_more: false
})
beforeEach(() => {
  sessionStorage.clear()
  vi.resetAllMocks()
  mocks.sessions.mockResolvedValue([{ session_id: 'A' }, { session_id: 'B' }])
  mocks.detail.mockImplementation(async (id: string) => ({
    session: { session_id: id },
    end_user_id: '42',
    target_agent_id: '101',
    closed: false
  }))
  mocks.close.mockResolvedValue({ session_id: 'A', status: 'closed' })
  mocks.runStatus.mockResolvedValue({ status: 'outcome_unknown' })
  mocks.history.mockImplementation(async (id: string) => history(id))
  mocks.observe.mockResolvedValue(undefined)
  mocks.confirm.mockResolvedValue(true)
  mocks.artifacts.mockResolvedValue([])
  mocks.goals.mockResolvedValue({ goal: null })
  mocks.collaboration.mockResolvedValue({})
})
afterEach(() => {
  wrapper?.unmount()
  document.body.innerHTML = ''
})
async function setup() {
  wrapper = mount(ChatPage, { attachTo: document.body })
  await flushPromises()
  const sessions = wrapper
    .findAllComponents(ElSelect)
    .find((field) => field.props('placeholder') === '历史会话')!
  sessions.vm.$emit('change', 'A')
  await flushPromises()
  const input = wrapper
    .findAllComponents(ElInput)
    .find((field) => field.props('placeholder') === '输入消息')!
  input.vm.$emit('update:modelValue', '未发送草稿')
  await flushPromises()
  return { sessions, input }
}
describe('聊天会话原子切换', () => {
  const artifact = (name: string, status = 'ready') => ({
    id: name,
    name,
    revision: 1,
    status,
    files: [{ file_id: name + ':file', path: name + '.txt', format: 'txt' }]
  })
  const artifactPanel = () => wrapper.get('[id="pane-artifacts"]')
  async function openArtifacts() {
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === '成果文件')!
      .trigger('click')
    await flushPromises()
  }
  it('XLSX 可下载和引用，Markdown 可在线预览', async () => {
    await setup()
    const report = artifact('库存成果')
    mocks.artifacts.mockResolvedValue([
      {
        ...report,
        files: [
          { file_id: 'sheet', path: 'inventory.xlsx', download_name: '库存.xlsx', format: 'xlsx' },
          { file_id: 'summary', path: 'summary.md', download_name: '汇总.md', format: 'md' }
        ]
      }
    ])
    const downloadUrl = 'https://download.example/inventory'
    const previewUrl = 'https://preview.example/summary'
    mocks.downloadTicket.mockResolvedValue({ url: downloadUrl })
    mocks.previewTicket.mockResolvedValue({ url: previewUrl, kind: 'markdown' })
    const fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => '## 库存汇总' })
    vi.stubGlobal('fetch', fetch)
    const launch = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await openArtifacts()
      const fileActions = (path: string) =>
        artifactPanel()
          .findAll('td .toolbar')
          .find((row) => row.get('span').text() === path)!
          .findAll('button')
      const sheet = fileActions('inventory.xlsx')
      expect(sheet.map((button) => button.text())).toEqual(['下载', '引用文件'])
      expect(sheet[1]!.attributes('disabled')).toBeUndefined()
      await sheet[0]!.trigger('click')
      await flushPromises()
      expect(mocks.downloadTicket.mock.calls).toEqual([[report.id, 'sheet']])
      expect(launch).toHaveBeenCalledOnce()
      expect(launch.mock.contexts[0]).toMatchObject({ href: downloadUrl, download: '库存.xlsx' })
      expect(mocks.previewTicket).not.toHaveBeenCalled()

      const preview = fileActions('summary.md').find((button) => button.text() === '预览')!
      await preview.trigger('click')
      await flushPromises()
      expect(mocks.previewTicket.mock.calls).toEqual([[report.id, 'summary']])
      expect(fetch).toHaveBeenCalledWith(previewUrl, { credentials: 'omit' })
      expect(document.body.textContent).toContain('## 库存汇总')
    } finally {
      launch.mockRestore()
      vi.unstubAllGlobals()
    }
  })
  it.each(['network', 'body', 'http'])(
    '预览内容%s失败说明恢复入口，手动重读原成果后恢复正文而不重发任务',
    async (failure) => {
      const rawFailure = new TypeError('Failed to fetch https://preview.example/?ticket=private')
      const fetch = vi.fn()
      if (failure === 'network') fetch.mockRejectedValueOnce(rawFailure)
      else if (failure === 'body')
        fetch.mockResolvedValueOnce({ ok: true, text: vi.fn().mockRejectedValue(rawFailure) })
      else fetch.mockResolvedValueOnce({ ok: false, status: 503 })
      fetch.mockResolvedValueOnce({ ok: true, text: async () => '已发布成果正文' })
      vi.stubGlobal('fetch', fetch)
      mocks.previewTicket.mockResolvedValue({ url: 'https://preview.example/report', kind: 'text' })
      try {
        await setup()
        mocks.artifacts.mockResolvedValue([artifact('A成果')])
        await openArtifacts()
        const preview = artifactPanel()
          .findAll('button')
          .find((button) => button.text() === '预览')!
        await preview.trigger('click')
        await flushPromises()
        expect(document.querySelector('.el-message')?.textContent).toContain('未能读取文件预览')
        expect(document.querySelector('.el-message')?.textContent).toContain(
          '再次点击“预览”获取链接'
        )
        expect(document.querySelector('.el-message')?.textContent).not.toContain('private')
        expect(document.querySelector('.el-message')?.textContent).not.toContain('已过期')
        expect(mocks.previewTicket).toHaveBeenCalledOnce()
        expect(fetch).toHaveBeenCalledOnce()
        await preview.trigger('click')
        await flushPromises()
        expect(document.body.textContent).toContain('已发布成果正文')
        await vi.waitFor(() =>
          expect(document.querySelector('.el-message')?.textContent ?? '').not.toContain(
            '未能读取文件预览'
          )
        )
        expect(mocks.previewTicket.mock.calls).toEqual([
          ['A成果', 'A成果:file'],
          ['A成果', 'A成果:file']
        ])
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(mocks.submit).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    }
  )
  it('未选择会话时说明前置条件，选择会话后自动读取当前成果', async () => {
    wrapper = mount(ChatPage, { attachTo: document.body })
    await flushPromises()
    await openArtifacts()
    expect(artifactPanel().text()).toContain('请先选择历史会话')
    expect(mocks.artifacts).not.toHaveBeenCalled()
    mocks.artifacts.mockResolvedValue([artifact('A成果')])
    wrapper
      .findAllComponents(ElSelect)
      .find((field) => field.props('placeholder') === '历史会话')!
      .vm.$emit('change', 'A')
    await flushPromises()
    expect(artifactPanel().text()).toContain('A成果')
    expect(artifactPanel().text()).toContain('可下载')
  })
  it('成果独立读取期间显示加载状态，不显示成功空态或锁住整个会话', async () => {
    await setup()
    let resolve!: (value: unknown[]) => void
    mocks.artifacts.mockReturnValue(
      new Promise((done) => {
        resolve = done
      })
    )
    await openArtifacts()
    expect(artifactPanel().text()).toContain('正在读取成果文件')
    expect(artifactPanel().text()).not.toContain('当前会话尚无成果文件')
    expect(
      wrapper
        .findAllComponents(ElSelect)
        .find((field) => field.props('placeholder') === '历史会话')!
        .props('disabled')
    ).toBe(false)
    expect(mocks.goals).not.toHaveBeenCalled()
    expect(mocks.collaboration).not.toHaveBeenCalled()
    resolve([])
    await flushPromises()
    expect(artifactPanel().text()).toContain('当前会话尚无成果文件')
  })
  it('首次读取失败提供重新读取入口，刷新失败保留已有成果', async () => {
    await setup()
    mocks.artifacts.mockRejectedValueOnce(new Error('成果读取暂时失败'))
    await openArtifacts()
    expect(artifactPanel().text()).toContain('尚未读取到成果文件，请重新读取')
    expect(artifactPanel().text()).not.toContain('当前会话尚无成果文件')
    mocks.artifacts.mockResolvedValueOnce([artifact('已读取成果')])
    await artifactPanel()
      .findAll('button')
      .find((button) => button.text() === '重新读取成果')!
      .trigger('click')
    await flushPromises()
    expect(artifactPanel().text()).toContain('已读取成果')
    mocks.artifacts.mockRejectedValueOnce(new Error('刷新失败'))
    await artifactPanel()
      .findAll('button')
      .find((button) => button.text() === '刷新成果')!
      .trigger('click')
    await flushPromises()
    expect(artifactPanel().text()).toContain('以下保留上次读取的成果')
    expect(artifactPanel().text()).toContain('已读取成果')
  })
  it('成果页内切换会话取消旧读取，迟到结果不能覆盖新会话', async () => {
    const { sessions } = await setup()
    let resolveOld!: (value: unknown[]) => void
    mocks.artifacts.mockReturnValueOnce(
      new Promise((done) => {
        resolveOld = done
      })
    )
    await openArtifacts()
    const oldSignal = mocks.artifacts.mock.calls[0]![1] as AbortSignal
    mocks.artifacts.mockResolvedValueOnce([artifact('B成果')])
    sessions.vm.$emit('change', 'B')
    await flushPromises()
    expect(oldSignal.aborted).toBe(true)
    expect(artifactPanel().text()).toContain('B成果')
    resolveOld([artifact('A旧成果')])
    await flushPromises()
    expect(artifactPanel().text()).not.toContain('A旧成果')
    expect(artifactPanel().text()).toContain('B成果')
  })
  it('停留在成果页时，运行结束后自动读取新成果', async () => {
    mocks.history.mockImplementation(async (id: string) => ({
      ...history(id),
      activities: [{ node_id: 'run:' + id, node_type: 'agent_runtime', status: 'running' }]
    }))
    await setup()
    await openArtifacts()
    expect(artifactPanel().text()).toContain('当前会话尚无成果文件')
    mocks.artifacts.mockResolvedValueOnce([artifact('刚生成的成果')])
    const observation = mocks.observe.mock.calls[0]![1] as {
      onHistory: (session: string, value: object) => void
    }
    observation.onHistory('A', {
      ...history('A'),
      activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'completed' }]
    })
    await flushPromises()
    expect(artifactPanel().text()).toContain('刚生成的成果')
  })
  it('离开成果页和卸载时取消读取，过期或失败文件说明原因且禁用操作', async () => {
    await setup()
    mocks.artifacts.mockResolvedValue([
      artifact('旧成果', 'expired'),
      artifact('失败成果', 'failed')
    ])
    await openArtifacts()
    expect(artifactPanel().text()).toContain('已过期')
    expect(artifactPanel().text()).toContain('不可用')
    const actions = artifactPanel()
      .findAll('button')
      .filter((button) => ['下载', '预览'].includes(button.text()))
    expect(actions).toHaveLength(4)
    actions.forEach((button) => expect(button.attributes('disabled')).toBeDefined())
    mocks.artifacts.mockReturnValue(new Promise(() => {}))
    await artifactPanel()
      .findAll('button')
      .find((button) => button.text() === '刷新成果')!
      .trigger('click')
    const pendingSignal = mocks.artifacts.mock.calls.at(-1)![1] as AbortSignal
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === '对话')!
      .trigger('click')
    await flushPromises()
    expect(pendingSignal.aborted).toBe(true)
    await openArtifacts()
    const lastSignal = mocks.artifacts.mock.calls.at(-1)![1] as AbortSignal
    wrapper.unmount()
    expect(lastSignal.aborted).toBe(true)
  })
  it('保留历史失败与取消说明，不标为最终回答，正常回答仍可辨认', async () => {
    mocks.history.mockResolvedValue({
      ...history('A'),
      messages: [
        {
          message_id: 'failed',
          role: 'assistant',
          content: '这组操作未执行，请拆成单步。',
          metadata: { phase: 'final', state: 'failed' }
        },
        {
          message_id: 'cancelled',
          role: 'assistant',
          content: '请求已取消。',
          metadata: { phase: 'final', state: 'cancelled' }
        },
        {
          message_id: 'done',
          role: 'assistant',
          content: '已完成核对。',
          metadata: { phase: 'final', state: 'completed' }
        }
      ]
    })
    await setup()
    const cards = wrapper.findAll('.debug-message')
    expect(cards[0]?.text()).toContain('未完成')
    expect(cards[0]?.text()).toContain('这组操作未执行')
    expect(cards[0]?.text()).not.toContain('最终回答')
    expect(cards[1]?.text()).toContain('已取消')
    expect(cards[2]?.text()).toContain('最终回答')
  })

  it.each([
    ['model_rate_limited', '模型服务限流，本次任务未完成'],
    ['tool_output_invalid', '工具已执行，但返回内容未通过格式校验'],
    ['workflow_output_schema_rejected', '工作流输出与声明的格式不一致'],
    ['tool_outcome_unknown', '工具执行结果尚未确认'],
    ['execution_output_closing_budget_insufficient', '无法为任务收尾预留足够额度']
  ])('运行过程解释正式原因 %s', async (reason, explanation) => {
    mocks.history.mockResolvedValue({
      ...history('A'),
      activities: [
        { node_id: 'run:A', node_type: 'agent_runtime', status: 'failed', render: { reason } }
      ]
    })
    await setup()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === '运行过程')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(explanation)
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it.each([
    ['running', false],
    ['terminated', true]
  ])('恢复 %s 运行时正确控制停止入口', async (status, disabled) => {
    mocks.history.mockResolvedValue({
      ...history('A'),
      activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status }]
    })
    await setup()
    const stop = wrapper.findAll('button').find((button) => button.text() === '停止运行')!
    expect(stop.attributes('disabled') !== undefined).toBe(disabled)
  })
  it.each([
    ['connected', '已连接'],
    ['reconnecting', '正在重连'],
    ['unavailable', '连接不可用'],
    ['future-state', 'future-state']
  ])('只读连接状态 %s 使用明确展示 %s，未知状态不猜测', async (state, label) => {
    mocks.observe.mockImplementation(
      async (_request, handlers: { onConnection?: (value: string) => void }) => {
        handlers.onConnection?.(state)
      }
    )
    await setup()
    expect(wrapper.get('.session-setup [role="status"]').text()).toBe(label)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('目标表单创建默认 256 轮并保留显式轮数', async () => {
    mocks.createGoal.mockResolvedValue({ goal: null })
    await setup()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === '计划与目标')!
      .trigger('click')
    await flushPromises()
    const goalField = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '目标')!
    const rounds = wrapper
      .findAllComponents(ElInputNumber)
      .find((input) => input.props('max') === 1024)!
    expect(rounds.props('modelValue')).toBe(256)
    await goalField.getComponent(ElInput).get('textarea').setValue('完成业务交付')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '创建目标')!
      .trigger('click')
    await flushPromises()
    expect(mocks.createGoal).toHaveBeenCalledWith('A', expect.any(String), '完成业务交付', 256)
    const currentGoalField = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '目标')!
    await currentGoalField.getComponent(ElInput).get('textarea').setValue('继续业务交付')
    wrapper
      .findAllComponents(ElInputNumber)
      .find((input) => input.props('max') === 1024)!
      .vm.$emit('update:modelValue', 1024)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '创建目标')!
      .trigger('click')
    await flushPromises()
    expect(mocks.createGoal).toHaveBeenLastCalledWith('A', expect.any(String), '继续业务交付', 1024)
  })
  it('保留目标页签切换会话时读取新目标，晚到的旧目标不能替换控制对象', async () => {
    const { sessions } = await setup()
    const second = {
      goal: {
        goal_id: 'goal-b',
        objective: '完成 B 的交付',
        state: 'ACTIVE',
        revision: 7,
        rounds_started: 2,
        max_rounds: 8
      }
    }
    let finishFirst!: (value: { goal: { objective: string } }) => void
    mocks.goals
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve
        })
      )
      .mockResolvedValueOnce(second)
    mocks.pauseGoal.mockResolvedValue({ goal: { ...second.goal, state: 'PAUSED', revision: 8 } })
    const tab = wrapper.findAll('[role="tab"]').find((item) => item.text() === '计划与目标')!
    await tab.trigger('click')
    await flushPromises()
    expect(mocks.goals.mock.calls.map(([id]) => id)).toEqual(['A'])

    sessions.vm.$emit('change', 'B')
    await flushPromises()
    expect(mocks.goals.mock.calls.map(([id]) => id)).toEqual(['A', 'B'])
    expect(tab.attributes('aria-selected')).toBe('true')
    expect(wrapper.text()).toContain('完成 B 的交付')

    finishFirst({ goal: { objective: '旧会话 A 的目标' } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧会话 A 的目标')
    expect(mocks.pauseGoal).not.toHaveBeenCalled()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '暂停')!
      .trigger('click')
    await flushPromises()
    expect(mocks.pauseGoal).toHaveBeenCalledExactlyOnceWith('B', expect.any(String), 7)
    expect(wrapper.text()).toContain('PAUSED')
  })
  it('按所选运行展示过程，默认最新轮次并保留关联子任务', async () => {
    const process = (run: string, title: string, root = run) => ({
      process_id: title,
      run_id: run,
      root_run_id: root,
      type: 'tool',
      status: 'failed',
      presentation: { title, summary: '工具调用失败', results: [], references: [] }
    })
    mocks.history.mockResolvedValue({
      ...history('A'),
      activities: [
        {
          node_id: 'run:A',
          node_type: 'agent_runtime',
          status: 'failed',
          started_at: '2026-11-17T04:00:00Z'
        },
        {
          node_id: 'run:B',
          node_type: 'agent_runtime',
          status: 'completed',
          started_at: '2026-11-17T04:01:00Z'
        }
      ],
      processes: [
        process('run:A', '较早轮次的工具'),
        process('run:B', '最新轮次的工具'),
        process('child', '本轮关联子任务', 'run:B')
      ]
    })
    await setup()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === '运行过程')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('最新轮次的工具')
    expect(wrapper.text()).toContain('本轮关联子任务')
    expect(wrapper.text()).not.toContain('较早轮次的工具')
    expect(wrapper.text()).not.toContain('succeeded')
    wrapper
      .findAllComponents(ElSelect)
      .find((select) => select.props('placeholder') === '选择运行')!
      .vm.$emit('update:modelValue', 'run:A')
    await flushPromises()
    expect(wrapper.text()).toContain('较早轮次的工具')
    expect(wrapper.text()).not.toContain('最新轮次的工具')
    expect(wrapper.text()).not.toContain('本轮关联子任务')
  })

  it('运行额度按明确选择读取，迟到的其他运行回执不能覆盖当前观察', async () => {
    mocks.history.mockResolvedValue({
      ...history('A'),
      activities: [
        {
          node_id: 'run:A',
          node_type: 'agent_runtime',
          status: 'failed',
          render: { reason: 'execution_budget_root_tool_calls_limit' }
        },
        {
          node_id: 'run:B',
          node_type: 'agent_runtime',
          status: 'completed',
          render: { reason: 'completed' }
        }
      ]
    })
    await setup()
    expect(mocks.budget).not.toHaveBeenCalled()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === '运行过程')!
      .trigger('click')
    await flushPromises()
    const runSelection = wrapper
      .findAllComponents(ElSelect)
      .find((select) => select.props('placeholder') === '选择运行')!
    expect(runSelection.props('modelValue')).toBe('run:B')
    expect(wrapper.text()).not.toContain('任务根的工具调用额度已耗尽。')
    runSelection.vm.$emit('update:modelValue', 'run:A')
    await flushPromises()
    const resources = {
      business_model_calls: '10',
      auxiliary_model_calls: '5',
      tool_calls: '20',
      knowledge_calls: '2',
      input_tokens: '1000',
      output_tokens: '1000',
      total_tokens: '1000'
    }
    const scope = {
      limits: resources,
      consumed: resources,
      reserved: resources,
      active_seconds_limit: '600',
      confirmed_active_millis: '1234'
    }
    const budget = (id: string) => ({
      run_id: id,
      root_run_id: 'root',
      scenario: 'STANDARD',
      role: 'PRIMARY',
      phase: 'BUSINESS',
      source_version: 'frozen-source:' + id,
      root: scope,
      run: scope,
      closing: { resources, active_seconds: '30' }
    })
    let finish!: (value: ReturnType<typeof budget>) => void
    mocks.budget
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      .mockResolvedValueOnce(budget('run:B'))
    const read = () => wrapper.findAll('button').find((button) => button.text() === '读取运行额度')!
    expect(wrapper.text()).toContain('任务根的工具调用额度已耗尽。')
    await read().trigger('click')
    await flushPromises()
    expect(mocks.budget).toHaveBeenCalledWith('A', 'run:A')
    wrapper
      .findAllComponents(ElSelect)
      .find((select) => select.props('placeholder') === '选择运行')!
      .vm.$emit('update:modelValue', 'run:B')
    await flushPromises()
    await read().trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('frozen-source:run:B')
    finish(budget('run:A'))
    await flushPromises()
    expect(wrapper.text()).not.toContain('frozen-source:run:A')
    expect(wrapper.text()).toContain('frozen-source:run:B')
  })
  it.each([
    ['', '1', '请先填写补充信息。'],
    ['补充内容', '01', '当前补充待办已失效，请重新读取会话，并按当前待办填写。']
  ])('补充回复校验区分空内容与失效待办：%s', async (text, revision, message) => {
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      pending_interactions: [
        {
          execution_id: 'input-run',
          run_revision: revision,
          interaction_type: 'user_input',
          tool_wait: { action_id: 'input-action', generation: '1' },
          question: '请提供补充信息'
        }
      ]
    })
    await setup()
    await wrapper.get('.pending-card textarea').setValue(text)
    await wrapper.get('.pending-card form').trigger('submit')
    await flushPromises()
    expect(
      Array.from(document.body.querySelectorAll('.el-message__content')).at(-1)?.textContent
    ).toContain(message)
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(wrapper.find('.pending-card').exists()).toBe(true)
  })

  it('Workflow受理回执只清原准确表单，迟到回执保留同Run新等待代次', async () => {
    const pending = (generation: string) => ({
      execution_id: 'workflow-run',
      run_revision: '9007199254740993',
      interaction_type: 'workflow_input',
      tool_wait: { action_id: 'workflow-action', generation },
      workflow_execution_id: 'workflow-execution',
      suspend_ref: 'workflow-suspend',
      execution_revision: '9007199254740995',
      resume_action_key: 'workflow-confirm',
      card: { type: 'confirm', title: `工作流等待 ${generation}`, body: '请确认当前工作流结果' }
    })
    const workflowHistory = (generation: string) => ({
      ...history('A'),
      pending_interactions: [pending(generation)]
    })
    const receipt = {
      status: 'queued',
      session_id: 'A',
      execution_id: 'workflow-run',
      input_id: 'reply-1'
    }
    mocks.history.mockResolvedValueOnce(workflowHistory('1'))
    await setup()
    let refresh!: (value: ReturnType<typeof workflowHistory>) => void
    mocks.history.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof workflowHistory>>((resolve) => {
          refresh = resolve
        })
    )
    mocks.submit.mockResolvedValueOnce(receipt)

    await wrapper.get('.pending-card form').trigger('submit')
    await flushPromises()
    expect(mocks.submit).toHaveBeenLastCalledWith({
      session_id: 'A',
      agent_id: '101',
      client_message_id: expect.any(String),
      context: { end_user_id: '42' },
      hitl_response: {
        execution_id: 'workflow-run',
        run_revision: '9007199254740993',
        workflow_input: {
          wait: { action_id: 'workflow-action', generation: '1' },
          execution_ref: 'workflow-execution',
          suspend_ref: 'workflow-suspend',
          execution_revision: '9007199254740995',
          action_key: 'workflow-confirm',
          response: {
            schema_id: 'application/json',
            canonical_json: '{"action":"confirm","response":""}'
          }
        }
      }
    })
    // 权威刷新仍挂起时，准确受理回执已经清除原表单，不能靠刷新掩盖本地匹配缺失。
    expect(wrapper.find('.pending-card').exists()).toBe(false)
    refresh(workflowHistory('2'))
    await flushPromises()
    expect(wrapper.get('.pending-card h3').text()).toBe('工作流等待 2')

    let accept!: (value: typeof receipt) => void
    mocks.submit.mockImplementationOnce(
      () =>
        new Promise<typeof receipt>((resolve) => {
          accept = resolve
        })
    )
    mocks.history.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof workflowHistory>>((resolve) => {
          refresh = resolve
        })
    )
    await wrapper.get('.pending-card form').trigger('submit')
    await flushPromises()
    expect(mocks.submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hitl_response: expect.objectContaining({
          workflow_input: expect.objectContaining({
            wait: { action_id: 'workflow-action', generation: '2' }
          })
        })
      })
    )
    const observation = mocks.observe.mock.calls[0]![1] as {
      onHistory: (session: string, value: ReturnType<typeof workflowHistory>) => void
    }
    observation.onHistory('A', workflowHistory('3'))
    await flushPromises()
    expect(wrapper.get('.pending-card h3').text()).toBe('工作流等待 3')

    accept({ ...receipt, input_id: 'reply-2' })
    await flushPromises()
    // 新等待先于旧回执到达；同Run、同revision和Action也必须按准确generation保留新表单。
    expect(wrapper.get('.pending-card h3').text()).toBe('工作流等待 3')
    expect(mocks.history).toHaveBeenCalledTimes(3)
    refresh(workflowHistory('3'))
    await flushPromises()
    expect(wrapper.get('.pending-card h3').text()).toBe('工作流等待 3')
  })

  it('运行过程表按正式 presentation 显示步骤和业务摘要', async () => {
    mocks.history.mockResolvedValue({
      ...history('A'),
      activities: [
        {
          node_id: 'run:A',
          node_type: 'agent_runtime',
          status: 'completed',
          started_at: '2026-11-17T04:00:00Z'
        }
      ],
      processes: [
        {
          process_id: 'process:A:tool',
          run_id: 'run:A',
          input_id: 'A',
          root_run_id: 'run:A',
          root_input_id: 'A',
          type: 'tool',
          sequence: 1,
          ordinal: 0,
          updated_sequence: 2,
          status: 'succeeded',
          presentation: {
            title: '查找已有成果',
            summary: '本次查询已完成，未找到已发布成果',
            results: [],
            references: []
          }
        }
      ]
    })
    await setup()
    const tab = wrapper.findAll('[role="tab"]').find((item) => item.text() === '运行过程')!
    await tab.trigger('click')
    await flushPromises()
    const cells = wrapper.findAll('td').map((cell) => cell.text())
    expect(cells).toContain('查找已有成果')
    expect(cells).toContain('本次查询已完成，未找到已发布成果')
  })

  it('切换等待任务保留各工具表单草稿，隐藏草稿仍触发离开确认', async () => {
    const pending = (id: string) => ({
      execution_id: id,
      run_revision: '1',
      interaction_type: 'tool_input',
      tool_wait: { action_id: id, generation: '1' },
      card: {
        type: 'tool_input',
        title: id,
        tool_wait: {
          action_id: id,
          generation: '1'
        },
        requests: [
          {
            id,
            message: '请填写',
            requested_schema: {
              type: 'object',
              properties: { text: { type: 'string' } }
            }
          }
        ]
      }
    })
    mocks.history.mockImplementation(async (id: string) => ({
      ...history(id),
      pending_interactions: [pending('first'), pending('second')]
    }))
    const { sessions, input } = await setup()
    input.vm.$emit('update:modelValue', '')
    const forms = wrapper.findAllComponents(ToolInputForm)
    expect(forms).toHaveLength(2)
    await forms[0]!.get('textarea').setValue('第一个任务的草稿')
    const selector = wrapper
      .findAllComponents(ElSelect)
      .find((field) => field.props('placeholder') === '选择需要回复的任务')!
    selector.vm.$emit('update:modelValue', 'second')
    await flushPromises()
    expect(forms[0]!.isVisible()).toBe(false)
    await forms[1]!.get('textarea').setValue('第二个任务的草稿')
    selector.vm.$emit('update:modelValue', 'first')
    await flushPromises()
    expect(forms[0]!.get<HTMLTextAreaElement>('textarea').element.value).toBe('第一个任务的草稿')
    expect(forms[1]!.get<HTMLTextAreaElement>('textarea').element.value).toBe('第二个任务的草稿')
    mocks.confirm.mockResolvedValue(false)
    sessions.vm.$emit('change', 'B')
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalled()
    expect(sessions.props('modelValue')).toBe('A')
    expect(forms[0]!.exists()).toBe(true)
  })
  it('取消切换保留当前身份和草稿', async () => {
    const { sessions, input } = await setup()
    mocks.confirm.mockResolvedValue(false)
    sessions.vm.$emit('change', 'B')
    await flushPromises()
    expect(sessions.props('modelValue')).toBe('A')
    expect(input.props('modelValue')).toBe('未发送草稿')
    expect(mocks.history).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('A消息')
  })
  it('历史读取失败保留原会话，成功后才清除草稿并订阅新会话', async () => {
    const { sessions, input } = await setup()
    mocks.history.mockRejectedValueOnce(new Error('历史读取失败'))
    sessions.vm.$emit('change', 'B')
    await flushPromises()
    expect(sessions.props('modelValue')).toBe('A')
    expect(input.props('modelValue')).toBe('未发送草稿')
    expect(wrapper.text()).toContain('A消息')
    expect(
      Array.from(document.body.querySelectorAll('.el-message__content')).at(-1)?.textContent
    ).toContain('历史读取失败')
    expect(mocks.observe).toHaveBeenCalledTimes(1)
    sessions.vm.$emit('change', 'B')
    await flushPromises()
    expect(sessions.props('modelValue')).toBe('B')
    expect(input.props('modelValue')).toBe('')
    expect(wrapper.text()).toContain('B消息')
    expect(wrapper.text()).not.toContain('A消息')
    expect(mocks.observe).toHaveBeenCalledTimes(2)
  })
})

describe('取消等待任务后的回复草稿隔离', () => {
  const waiting = (id: string, generation = '1'): RuntimePendingInteraction => ({
    execution_id: id,
    interaction_type: 'user_input',
    run_revision: '5',
    tool_wait: { action_id: `${id}-ask`, generation },
    question: id === 'ask-A' ? '请输入箱数' : '请输入交付时间'
  })
  const snapshot = (items: RuntimePendingInteraction[]) => ({
    ...history('A'),
    pending_interactions: items
  })
  async function select(id: string) {
    wrapper
      .findAllComponents(ElSelect)
      .find((field) => field.props('placeholder') === '选择需要回复的任务')!
      .vm.$emit('update:modelValue', id)
    await flushPromises()
  }
  async function stopWaiting() {
    await wrapper
      .get('.pending-card')
      .findAll('button')
      .find((button) => button.text() === '停止此等待任务')!
      .trigger('click')
    await flushPromises()
  }
  const unloadBlocked = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  async function observe(items: RuntimePendingInteraction[]) {
    mocks.observe.mock.calls[0]![1].onHistory('A', snapshot(items))
    await flushPromises()
  }

  it('取消A后保留B与普通草稿，B完成且普通草稿清空后离页不再误报未保存', async () => {
    mocks.history.mockResolvedValueOnce(snapshot([waiting('ask-A'), waiting('ask-B')]))
    const { input } = await setup()
    await wrapper.get('.pending-card textarea').setValue('12箱')
    await select('ask-B')
    await wrapper.get('.pending-card textarea').setValue('周五下午')
    await select('ask-A')
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '12箱')
    mocks.cancelRun.mockResolvedValueOnce({ status: 'cancelled' })
    mocks.history.mockResolvedValueOnce(snapshot([waiting('ask-B')]))
    await stopWaiting()
    expect(mocks.cancelRun).toHaveBeenCalledWith('A', 'ask-A')
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '周五下午')
    expect(input.props('modelValue')).toBe('未发送草稿')
    expect(unloadBlocked()).toBe(true)

    mocks.submit.mockResolvedValueOnce({ status: 'accepted', session_id: 'A' })
    mocks.history.mockResolvedValueOnce(snapshot([]))
    await wrapper.get('.pending-card form').trigger('submit')
    await flushPromises()
    expect(mocks.submit.mock.calls[0]![0].hitl_response).toEqual({
      execution_id: 'ask-B',
      run_revision: '5',
      human_input: { wait: { action_id: 'ask-B-ask', generation: '1' }, text: '周五下午' }
    })
    expect(wrapper.find('.pending-card').exists()).toBe(false)
    expect(input.props('modelValue')).toBe('未发送草稿')
    input.vm.$emit('update:modelValue', '')
    await flushPromises()
    expect(unloadBlocked()).toBe(false)
    mocks.confirm.mockClear()
    expect(await confirmPageLeave()).toBe(true)
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it.each(['generation', 'action', 'checkpoint'])(
    '准确待办刷新保留草稿，%s身份更换不继承且不残留隐藏草稿',
    async (changed) => {
      const original: RuntimePendingInteraction =
        changed === 'checkpoint'
          ? {
              execution_id: 'checkpoint-run',
              run_revision: '5',
              pending_ref: 'checkpoint-pending',
              checkpoint_revision: '3',
              question: '补充当前检查点的说明'
            }
          : waiting('ask-A')
      mocks.history.mockResolvedValueOnce(snapshot([original]))
      const { input } = await setup()
      input.vm.$emit('update:modelValue', '')
      await wrapper.get('.pending-card textarea').setValue('12箱')
      await observe([{ ...original }])
      expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '12箱')
      const next: RuntimePendingInteraction =
        changed === 'checkpoint'
          ? { ...original, checkpoint_revision: '4' }
          : {
              ...original,
              tool_wait: {
                action_id: changed === 'action' ? 'ask-A-next' : 'ask-A-ask',
                generation: changed === 'generation' ? '2' : '1'
              }
            }
      await observe([next])
      expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '')
      expect(unloadBlocked()).toBe(false)
      await observe([])
      expect(wrapper.find('.pending-card').exists()).toBe(false)
      mocks.confirm.mockClear()
      expect(await confirmPageLeave()).toBe(true)
      expect(mocks.confirm).not.toHaveBeenCalled()
    }
  )

  it('取消失败及取消后历史读取失败均保留仍有效的待办草稿', async () => {
    mocks.history.mockResolvedValueOnce(snapshot([waiting('ask-A'), waiting('ask-B')]))
    const { input } = await setup()
    await wrapper.get('.pending-card textarea').setValue('12箱')
    await select('ask-B')
    await wrapper.get('.pending-card textarea').setValue('周五下午')
    await select('ask-A')
    mocks.cancelRun.mockRejectedValueOnce(new Error('取消未完成'))
    await stopWaiting()
    expect(mocks.history).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '12箱')

    mocks.cancelRun.mockResolvedValueOnce({ status: 'cancelled' })
    mocks.history.mockRejectedValueOnce(new Error('历史读取失败'))
    await stopWaiting()
    expect(mocks.history).toHaveBeenCalledTimes(2)
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '12箱')
    await select('ask-B')
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '周五下午')
    expect(input.props('modelValue')).toBe('未发送草稿')
    input.vm.$emit('update:modelValue', '')
    await flushPromises()
    expect(unloadBlocked()).toBe(true)
    expect(mocks.submit).not.toHaveBeenCalled()
  })
})

describe('历史会话绑定与关闭', () => {
  const button = (label: string) => wrapper.findAll('button').find((item) => item.text() === label)!
  it('Agent停用仍能停止原有活动运行，输入与发送保持禁用', async () => {
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A' },
      end_user_id: '42',
      target_agent_id: '101',
      closed: false,
      agent: { id: 101, status: 'disabled' }
    })
    mocks.history.mockResolvedValue({
      ...history('A'),
      activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'running' }]
    })
    const { input } = await setup()
    expect(input.find('textarea').attributes('disabled')).toBeDefined()
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(button('停止运行').attributes('disabled')).toBeUndefined()
    await button('停止运行').trigger('click')
    await flushPromises()
    expect(mocks.cancelRun).toHaveBeenCalledExactlyOnceWith('A', 'run:A')
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it.each(['disabled', 'draft', 'archived'])(
    '历史Agent状态%s阻止执行并保留历史与关闭入口',
    async (status) => {
      mocks.detail.mockResolvedValue({
        session: { session_id: 'A' },
        end_user_id: '42',
        target_agent_id: '101',
        closed: false,
        agent: { id: 101, name: '验收助手', status }
      })
      await setup()
      expect(wrapper.text()).toContain('当前会话绑定的智能体不可执行')
      expect(wrapper.text()).toContain('读取会话状态')
      expect(wrapper.text()).toContain('A消息')
      expect(button('发送').attributes('disabled')).toBeDefined()
      expect(button('附加文件').attributes('disabled')).toBeDefined()
      expect(button('关闭会话').attributes('disabled')).toBeUndefined()
      await button('新会话').trigger('click')
      await flushPromises()
      expect(wrapper.text()).not.toContain('当前会话绑定的智能体不可执行')
      expect(mocks.submit).not.toHaveBeenCalled()
    }
  )
  it('读取Agent停用状态后保留草稿，读取失败不解锁，重新发布后重读恢复编辑', async () => {
    const { input } = await setup()
    const detail = {
      session: { session_id: 'A' },
      end_user_id: '42',
      target_agent_id: '101',
      closed: false
    }
    mocks.detail.mockResolvedValue({ ...detail, agent: { id: 101, status: 'disabled' } })
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('当前会话绑定的智能体不可执行（已停用）')
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(input.props('modelValue')).toBe('未发送草稿')
    mocks.detail.mockRejectedValueOnce(new Error('读取暂时失败'))
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(button('发送').attributes('disabled')).toBeDefined()
    mocks.detail.mockResolvedValue({ ...detail, agent: { id: 101, status: 'published' } })
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('当前会话绑定的智能体不可执行')
    expect(button('发送').attributes('disabled')).toBeUndefined()
    expect(input.props('modelValue')).toBe('未发送草稿')
    expect(wrapper.text()).toContain('A消息')
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('团队会话不以详情中的Agent状态推断整个团队不可执行', async () => {
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A', team_id: 'team-A' },
      end_user_id: '42',
      target_agent_id: null,
      closed: false,
      agent: { id: 101, status: 'disabled' }
    })
    await setup()
    expect(wrapper.text()).not.toContain('当前会话绑定的智能体不可执行')
    expect(button('发送').attributes('disabled')).toBeUndefined()
  })
  it('原消息结果未知时停用状态阻止重发但保留只读核对，恢复后仍是原请求', async () => {
    await setup()
    mocks.submit.mockRejectedValueOnce(new Error('连接中断'))
    await button('发送').trigger('click')
    await flushPromises()
    const original = mocks.submit.mock.calls[0]![0]
    const detail = {
      session: { session_id: 'A' },
      end_user_id: '42',
      target_agent_id: '101',
      closed: false
    }
    mocks.detail.mockResolvedValue({ ...detail, agent: { id: 101, status: 'disabled' } })
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(button('重试原消息').attributes('disabled')).toBeDefined()
    expect(button('核对原消息受理').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('本次消息受理结果尚未确认')
    mocks.detail.mockResolvedValue({ ...detail, agent: { id: 101, status: 'published' } })
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(button('重试原消息').attributes('disabled')).toBeUndefined()
    expect(mocks.submit).toHaveBeenCalledOnce()
    mocks.submit.mockRejectedValueOnce(new Error('连接仍中断'))
    await button('重试原消息').trigger('click')
    await flushPromises()
    expect(mocks.submit.mock.calls[1]![0]).toEqual(original)
  })
  it('历史切换恢复服务端字符串用户和Agent绑定，再发送使用原绑定', async () => {
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A' },
      end_user_id: '9223372036854775806',
      target_agent_id: '9223372036854775807',
      closed: false
    })
    await setup()
    expect(
      wrapper
        .findAllComponents(ElSelect)
        .find((item) => item.props('placeholder') === '终端用户')!
        .props('modelValue')
    ).toBe('9223372036854775806')
    expect(
      wrapper
        .findAllComponents(ElSelect)
        .find((item) => item.props('placeholder') === '选择智能体或团队')!
        .props('modelValue')
    ).toBe('agent:9223372036854775807')
    await button('发送').trigger('click')
    await flushPromises()
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({
      session_id: 'A',
      agent_id: '9223372036854775807',
      context: { end_user_id: '9223372036854775806' }
    })
  })
  it('团队历史恢复目标并用已有用户与团队参数筛选，不切换活动会话', async () => {
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A', team_id: 'team-B' },
      end_user_id: '43',
      target_agent_id: null,
      closed: false
    })
    await setup()
    const scope = wrapper
      .findAllComponents(ElSelect)
      .find((item) => item.props('placeholder') === '历史范围')!
    scope.vm.$emit('update:modelValue', 'selected')
    scope.vm.$emit('change', 'selected')
    await flushPromises()
    expect(mocks.sessions).toHaveBeenLastCalledWith(
      { endUserId: '43', teamId: 'team-B', agentId: undefined },
      expect.any(AbortSignal)
    )
    expect(
      wrapper
        .findAllComponents(ElSelect)
        .find((item) => item.props('placeholder') === '历史会话')!
        .props('modelValue')
    ).toBe('A')
  })
  it('已关闭会话保留历史并禁止发送和目标修改，新会话可继续', async () => {
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A' },
      end_user_id: '42',
      target_agent_id: '101',
      closed: true
    })
    await setup()
    expect(wrapper.text()).toContain('此会话已关闭')
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(button('关闭会话').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('A消息')
    await button('新会话').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('此会话已关闭')
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('关闭成功后直接采用回执，详情不可读也保留输入和历史且不再请求', async () => {
    await setup()
    mocks.detail.mockClear()
    mocks.detail.mockRejectedValue(new Error('详情暂不可读'))
    await button('关闭会话').trigger('click')
    await flushPromises()
    expect(mocks.close).toHaveBeenCalledExactlyOnceWith('A')
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('此会话已关闭')
    expect(wrapper.text()).not.toContain('关闭结果尚待核对')
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(button('关闭会话').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('A消息')
    expect(
      wrapper
        .findAllComponents(ElInput)
        .find((item) => item.props('placeholder') === '输入消息')!
        .props('modelValue')
    ).toBe('未发送草稿')
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it.each([
    { session_id: 'B', status: 'closed' },
    { session_id: 'A', status: 'open' }
  ])('不匹配关闭回执 $session_id/$status 保留原会话待核对状态', async (receipt) => {
    await setup()
    mocks.detail.mockClear()
    mocks.close.mockResolvedValue(receipt)
    await button('关闭会话').trigger('click')
    await flushPromises()
    expect(mocks.close).toHaveBeenCalledExactlyOnceWith('A')
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('关闭结果尚待核对')
    expect(wrapper.text()).not.toContain('此会话已关闭')
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(button('关闭会话').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('A消息')
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('关闭被权限契约明确拒绝后恢复可编辑状态，不把拒绝标记为未知', async () => {
    await setup()
    mocks.close.mockRejectedValue(
      new HttpClientError({ status: 403, code: 'FORBIDDEN', userMessage: '无权关闭会话' })
    )
    await button('关闭会话').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('关闭结果尚待核对')
    expect(button('发送').attributes('disabled')).toBeUndefined()
    expect(mocks.close).toHaveBeenCalledTimes(1)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('关闭响应丢失后只读核对，不重复写；确认权威关闭状态后展示已关闭', async () => {
    await setup()
    mocks.close.mockRejectedValue(new Error('连接中断'))
    await button('关闭会话').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('关闭结果尚待核对')
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(button('关闭会话').attributes('disabled')).toBeDefined()
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('关闭结果尚待核对')
    expect(button('关闭会话').attributes('disabled')).toBeDefined()
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A' },
      end_user_id: '42',
      target_agent_id: '101',
      closed: true
    })
    await button('读取会话状态').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('此会话已关闭')
    expect(mocks.close).toHaveBeenCalledTimes(1)
    expect(mocks.submit).not.toHaveBeenCalled()
  })
})

describe('结果未知后的原运行核对', () => {
  const process = (run = 'run:A', sequence = 7, status = 'outcome_unknown') => ({
    process_id: `model:${run}`,
    run_id: run,
    root_run_id: run,
    input_id: 'input',
    root_input_id: 'input',
    type: 'reasoning',
    status,
    sequence: 2,
    ordinal: 0,
    updated_sequence: sequence,
    presentation: { title: '模型调用', summary: '模型结果未知', results: [], references: [] }
  })
  const snapshot = (items = [process()]) => ({
    ...history('A'),
    processes: items,
    activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'running' }]
  })
  const observer = () =>
    mocks.observe.mock.calls[0]![1] as {
      onHistory: (session: string, value: ReturnType<typeof snapshot>) => void
      onEvent: (event: { event: string; data: Record<string, unknown> }) => void
    }
  const stop = () => wrapper.findAll('button').find((button) => button.text() === '停止运行')!
  const inspect = () =>
    wrapper.findAll('button').find((button) => button.text() === '核对运行结果')!
  it.each(['cancelled', 'failed', 'completed', 'terminated', 'running', 'outcome_unknown'])(
    '公开过程根据自身运行%s区分最后记录，父状态不覆盖子过程或已知结果',
    async (status) => {
      mocks.history.mockResolvedValueOnce({
        ...snapshot([
          {
            ...process('run:A', 7, 'running'),
            presentation: { title: '在途模型', summary: '已登记', results: [], references: [] }
          },
          { ...process('child', 8, 'waiting'), root_run_id: 'run:A' },
          { ...process('finished', 9, 'succeeded'), run_id: 'run:A', root_run_id: 'run:A' }
        ]),
        activities: [
          { node_id: 'child', node_type: 'agent_runtime', status: 'running' },
          { node_id: 'run:A', node_type: 'agent_runtime', status }
        ]
      })
      await setup()
      const selector = wrapper
        .findAllComponents(ElSelect)
        .find((field) => field.props('placeholder') === '选择运行')!
      selector.vm.$emit('update:modelValue', 'run:A')
      await wrapper
        .findAll('[role="tab"]')
        .find((tab) => tab.text() === '运行过程')!
        .trigger('click')
      await flushPromises()
      const rows = wrapper.findAll('.el-table__body tr')
      const own = rows.find((row) => row.text().includes('在途模型'))!
      const ended = ['cancelled', 'failed', 'completed', 'terminated'].includes(status)
      expect(own.text().includes('最后记录：运行中')).toBe(ended)
      expect(rows.some((row) => row.text().includes('最后记录：等待中'))).toBe(false)
      expect(rows.some((row) => row.text().includes('最后记录：已完成'))).toBe(false)
      expect(wrapper.text().includes('不能据此判断外部操作是否已停止或成功')).toBe(ended)
      expect(mocks.submit).not.toHaveBeenCalled()
      expect(mocks.cancelRun).not.toHaveBeenCalled()
    }
  )
  it.each(['outcome_unknown', 'running', 'suspended'])(
    '历史结果未知时查询原Run，按权威%s决定运行展示',
    async (status) => {
      mocks.history.mockResolvedValueOnce(snapshot())
      mocks.runStatus.mockResolvedValue({ status })
      await setup()
      expect(mocks.runStatus).toHaveBeenCalledExactlyOnceWith('A', 'run:A')
      expect(wrapper.text().includes('此次运行结果待核实')).toBe(status === 'outcome_unknown')
      expect(stop().attributes('disabled') !== undefined).toBe(status === 'outcome_unknown')
      const runSelector = wrapper
        .findAllComponents(ElSelect)
        .find((field) => field.props('placeholder') === '选择运行')!
      expect(runSelector.text()).toContain(
        status === 'outcome_unknown' ? '结果待核实' : status === 'suspended' ? '已挂起' : '运行中'
      )
      expect(mocks.submit).not.toHaveBeenCalled()
      expect(mocks.cancelRun).not.toHaveBeenCalled()
      observer().onHistory('A', {
        ...snapshot(),
        activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'completed' }]
      })
      await flushPromises()
      expect(stop().attributes('disabled')).toBeDefined()
      expect(wrapper.text()).not.toContain('此次运行结果待核实')
    }
  )
  it('在线未知事件和重复历史只核对一次，显式核对只读且不覆盖草稿', async () => {
    mocks.history.mockResolvedValue(snapshot([]))
    const { input } = await setup()
    mocks.history.mockResolvedValue(snapshot())
    observer().onEvent({ event: 'process.finished', data: process() })
    await flushPromises()
    observer().onHistory('A', snapshot())
    await flushPromises()
    expect(mocks.runStatus).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('此次运行结果待核实')
    await inspect().trigger('click')
    await flushPromises()
    expect(mocks.runStatus.mock.calls).toEqual([
      ['A', 'run:A'],
      ['A', 'run:A']
    ])
    expect(input.props('modelValue')).toBe('未发送草稿')
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('查询失败保留核对入口，手动恢复后只采用确定状态', async () => {
    mocks.history.mockResolvedValueOnce(snapshot())
    mocks.runStatus.mockRejectedValueOnce(new Error('状态读取失败'))
    await setup()
    expect(wrapper.text()).toContain('原运行状态尚未核实')
    expect(stop().attributes('disabled')).toBeUndefined()
    mocks.runStatus.mockResolvedValue({ status: 'outcome_unknown' })
    await inspect().trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('此次运行结果待核实')
    expect(stop().attributes('disabled')).toBeDefined()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('一个未知Run不停止另一个活跃Run，子过程不决定根状态', async () => {
    mocks.history.mockResolvedValueOnce({
      ...snapshot([process(), { ...process('child'), root_run_id: 'run:B' }]),
      activities: [
        { node_id: 'run:A', node_type: 'agent_runtime', status: 'running' },
        { node_id: 'run:B', node_type: 'agent_runtime', status: 'running' }
      ]
    })
    await setup()
    expect(mocks.runStatus).toHaveBeenCalledExactlyOnceWith('A', 'run:A')
    expect(stop().attributes('disabled')).toBeUndefined()
    await stop().trigger('click')
    expect(mocks.cancelRun).toHaveBeenCalledWith('A', 'run:B')
  })
  it.each(['session', 'completed', 'newer-process'])(
    '迟到查询不能覆盖%s后的状态',
    async (change) => {
      mocks.history.mockResolvedValueOnce(snapshot())
      let finish!: (value: { status: string }) => void
      mocks.runStatus.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      const { sessions } = await setup()
      if (change === 'session') {
        sessions.vm.$emit('change', 'B')
        await flushPromises()
      } else if (change === 'completed') {
        mocks.history.mockResolvedValue({
          ...snapshot(),
          activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'completed' }]
        })
        observer().onEvent({
          event: 'execution.completed',
          data: { run_id: 'run:A', status: 'completed' }
        })
      } else observer().onEvent({ event: 'process.started', data: process('run:A', 8, 'running') })
      await flushPromises()
      finish({ status: 'outcome_unknown' })
      await flushPromises()
      expect(wrapper.text()).not.toContain('此次运行结果待核实')
      expect(wrapper.text()).not.toContain('原运行状态尚未核实')
      expect(mocks.submit).not.toHaveBeenCalled()
    }
  )
})

describe('已加载历史分页与最新消息合并', () => {
  const message = (id: string, version: number, content: string) => ({
    message_id: id,
    message_version: version,
    role: 'assistant' as const,
    content,
    created_at: '2026-11-04T00:00:00Z',
    metadata: {},
    references: []
  })
  const page = (
    session: string,
    messages: ReturnType<typeof message>[],
    more: boolean,
    before?: string
  ) => ({
    ...history(session),
    messages,
    has_more: more,
    next_before_message_id: before
  })
  const observer = (index = 0) =>
    mocks.observe.mock.calls[index]![1] as {
      onHistory: (session: string, value: ReturnType<typeof page>) => void
      onEvent: (event: { event: string; data: Record<string, unknown> }) => void
    }
  async function older() {
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '加载较早消息')!
      .trigger('click')
    await flushPromises()
  }
  const contents = () => wrapper.findAll('.debug-message').map((card) => card.text())

  function scrollArea() {
    const area = wrapper.get('.debug-messages')
    const element = area.element as HTMLElement
    let top = 0
    Object.defineProperties(element, {
      clientHeight: { configurable: true, get: () => 200 },
      scrollHeight: {
        configurable: true,
        get: () => 200 + element.querySelectorAll('.debug-message').length * 150
      },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, element.scrollHeight - element.clientHeight))
        }
      }
    })
    return { area, element }
  }

  it('追加消息和流式正文更新时跟随底部', async () => {
    await setup()
    const { area, element } = scrollArea()
    observer().onHistory('A', page('A', [message('new', 1, '新回复')], false))
    await flushPromises()
    expect(element.scrollTop).toBe(element.scrollHeight - element.clientHeight)
    await area.trigger('scroll')
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => 900 })
    observer().onEvent({
      event: 'message.delta',
      data: message('new', 2, '继续增长的回复正文')
    })
    await flushPromises()
    expect(element.scrollTop).toBe(700)
  })

  it('上翻阅读时保持位置，点击查看最新消息后恢复跟随', async () => {
    await setup()
    const { area, element } = scrollArea()
    element.scrollTop = 20
    await area.trigger('scroll')
    observer().onHistory('A', page('A', [message('new', 1, '新回复')], false))
    await flushPromises()
    expect(element.scrollTop).toBe(20)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '查看最新消息')!
      .trigger('click')
    await flushPromises()
    expect(element.scrollTop).toBe(element.scrollHeight - element.clientHeight)
    observer().onEvent({ event: 'message.delta', data: message('next', 1, '下一条回复') })
    await flushPromises()
    expect(element.scrollTop).toBe(element.scrollHeight - element.clientHeight)
  })

  it('手动滚到底部恢复跟随，切换会话后定位最新消息', async () => {
    await setup()
    const { area, element } = scrollArea()
    await area.trigger('scroll')
    element.scrollTop = element.scrollHeight
    await area.trigger('scroll')
    observer().onEvent({ event: 'message.delta', data: message('new', 1, '新回复') })
    await flushPromises()
    expect(element.scrollTop).toBe(element.scrollHeight - element.clientHeight)
    element.scrollTop = 0
    await area.trigger('scroll')
    wrapper
      .findAllComponents(ElSelect)
      .find((field) => field.props('placeholder') === '历史会话')!
      .vm.$emit('change', 'B')
    await flushPromises()
    expect(element.scrollTop).toBe(element.scrollHeight - element.clientHeight)
  })

  it('加载较早消息保留原阅读位置，后续新消息不抢走视野', async () => {
    mocks.history.mockResolvedValueOnce(page('A', [message('tail', 1, '尾页')], true, 'tail'))
    await setup()
    const { area, element } = scrollArea()
    element.scrollTop = 20
    await area.trigger('scroll')
    mocks.history.mockResolvedValueOnce(page('A', [message('head', 1, '较早正文')], false))
    await older()
    expect(element.scrollTop).toBe(170)
    observer().onEvent({ event: 'message.delta', data: message('new', 1, '新回复') })
    await flushPromises()
    expect(element.scrollTop).toBe(170)
  })

  it('最新观察和运行后刷新保留早页，同身份消息只采用最高版本', async () => {
    mocks.history.mockResolvedValueOnce(
      page('A', [message('shared', 2, '当前版本2')], true, 'shared')
    )
    await setup()
    mocks.history.mockResolvedValueOnce(
      page('A', [message('old', 1, '最早正文'), message('shared', 1, '过期版本1')], false)
    )
    await older()
    observer().onHistory(
      'A',
      page(
        'A',
        [message('shared', 3, '最新版本3'), message('new', 1, '新回复版本1')],
        true,
        'shared'
      )
    )
    await flushPromises()
    expect(contents()).toEqual([
      expect.stringContaining('最早正文'),
      expect.stringContaining('最新版本3'),
      expect.stringContaining('新回复版本1')
    ])
    mocks.history.mockResolvedValueOnce(
      page(
        'A',
        [message('shared', 2, '迟到版本2'), message('new', 2, '新回复版本2')],
        true,
        'shared'
      )
    )
    observer().onEvent({ event: 'execution.completed', data: { run_id: 'run:A' } })
    await flushPromises()
    expect(contents()).toEqual([
      expect.stringContaining('最早正文'),
      expect.stringContaining('最新版本3'),
      expect.stringContaining('新回复版本2')
    ])
    expect(wrapper.text()).not.toContain('过期版本1')
    expect(wrapper.text()).not.toContain('迟到版本2')
    expect(wrapper.findAll('button').some((button) => button.text() === '加载较早消息')).toBe(false)
  })

  it('最新页不替换最早分页游标，历史耗尽后不会重新打开分页', async () => {
    const latest = page('A', [message('tail', 1, '尾页正文')], true, 'tail')
    mocks.history.mockResolvedValueOnce(latest)
    await setup()
    mocks.history.mockResolvedValueOnce(
      page('A', [message('middle', 1, '中间正文')], true, 'middle')
    )
    await older()
    observer().onHistory('A', latest)
    await flushPromises()
    mocks.history.mockResolvedValueOnce(page('A', [message('head', 1, '首段正文')], false))
    await older()
    expect(mocks.history).toHaveBeenLastCalledWith('A', 'middle')
    expect(mocks.history.mock.calls[1]).toEqual(['A', 'tail'])
    observer().onHistory('A', latest)
    await flushPromises()
    expect(wrapper.findAll('button').some((button) => button.text() === '加载较早消息')).toBe(false)
    expect(contents()).toEqual([
      expect.stringContaining('首段正文'),
      expect.stringContaining('中间正文'),
      expect.stringContaining('尾页正文')
    ])
  })

  it('较早页与当前边界重叠时去重，保留高版本及最新运行状态', async () => {
    mocks.history.mockResolvedValueOnce({
      ...page('A', [message('edge', 4, '边界最新正文')], true, 'edge'),
      activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'running' }]
    })
    await setup()
    mocks.history.mockResolvedValueOnce({
      ...page('A', [message('first', 1, '较早正文'), message('edge', 2, '边界旧正文')], false),
      activities: [{ node_id: 'run:A', node_type: 'agent_runtime', status: 'completed' }]
    })
    await older()
    expect(contents()).toEqual([
      expect.stringContaining('较早正文'),
      expect.stringContaining('边界最新正文')
    ])
    expect(wrapper.text()).not.toContain('边界旧正文')
    expect(
      wrapper
        .findAll('button')
        .find((button) => button.text() === '停止运行')!
        .attributes('disabled')
    ).toBeUndefined()
  })

  it('切换会话清除前一会话分页，前一观察回调不能回填', async () => {
    mocks.history.mockResolvedValueOnce(page('A', [message('A-tail', 1, '甲尾页')], true, 'A-tail'))
    const { sessions } = await setup()
    mocks.history.mockResolvedValueOnce(page('A', [message('A-head', 1, '甲早页')], false))
    await older()
    const previous = observer()
    mocks.history.mockResolvedValueOnce(page('B', [message('B-tail', 1, '乙尾页')], true, 'B-tail'))
    sessions.vm.$emit('change', 'B')
    await flushPromises()
    previous.onHistory('A', page('A', [message('A-late', 5, '甲迟到正文')], false))
    await flushPromises()
    expect(contents()).toEqual([expect.stringContaining('乙尾页')])
    mocks.history.mockResolvedValueOnce(page('B', [message('B-head', 1, '乙早页')], false))
    await older()
    expect(mocks.history).toHaveBeenLastCalledWith('B', 'B-tail')
    expect(contents()).toEqual([
      expect.stringContaining('乙早页'),
      expect.stringContaining('乙尾页')
    ])
    expect(wrapper.text()).not.toContain('甲')
  })
})

describe('工作流待办回复历史与明确选择', () => {
  const actions = [
    { id: 'revise', label: '返回修改' },
    { id: 'publish', label: '确认发布' }
  ]
  function waiting(card?: HITLCard, generation = '7'): RuntimePendingInteraction {
    return {
      execution_id: 'workflow-run',
      interaction_type: 'workflow_input',
      run_revision: '9007199254740993',
      tool_wait: { action_id: 'workflow-action', generation },
      workflow_execution_id: 'workflow-execution',
      suspend_ref: 'workflow-suspend',
      execution_revision: '9007199254740995',
      resume_action_key: 'workflow-choice',
      question: '请补充处理要求',
      ...(card ? { card } : {})
    }
  }
  const card = (type = 'select'): HITLCard => ({
    card_id: 'workflow-card',
    type,
    title: '审核处理方式',
    body: '请选择如何处理当前成果',
    actions
  })
  async function click(label: string) {
    const button = wrapper.findAll('button').find((item) => item.text() === label)
    expect(button, `应显示操作“${label}”`).toBeDefined()
    await button!.trigger('click')
    await flushPromises()
  }

  it('无补充文字的确认卡提交原action和可读选择内容', async () => {
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      pending_interactions: [
        waiting({ ...card('confirm'), actions: [{ id: 'approve', label: '  确认发布  ' }] })
      ]
    })
    mocks.submit.mockResolvedValue({ status: 'accepted', session_id: 'A' })
    const { input } = await setup()
    await click('确认发布')
    expect(mocks.submit).toHaveBeenCalledOnce()
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({
      content: [{ type: 'text', text: '已选择：确认发布' }],
      hitl_response: {
        workflow_input: {
          response: {
            schema_id: 'application/json',
            canonical_json: '{"action":"approve","response":""}'
          }
        }
      }
    })
    expect(wrapper.find('.pending-card').exists()).toBe(false)
    expect(input.props('modelValue')).toBe('未发送草稿')
  })

  it.each(actions)('多项选择 $id 保留准确action、原标签与未裁剪补充', async (selected) => {
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      pending_interactions: [waiting(card())]
    })
    mocks.submit.mockResolvedValue({ status: 'accepted', session_id: 'A' })
    await setup()
    const reply = '  请核对订单\n保留这一行  '
    await wrapper.get('.pending-card textarea').setValue(reply)
    await click(selected.label)
    expect(mocks.submit).toHaveBeenCalledOnce()
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({
      session_id: 'A',
      agent_id: '101',
      content: [{ type: 'text', text: `已选择：${selected.label}\n${reply}` }],
      hitl_response: {
        execution_id: 'workflow-run',
        run_revision: '9007199254740993',
        workflow_input: {
          wait: { action_id: 'workflow-action', generation: '7' },
          execution_ref: 'workflow-execution',
          suspend_ref: 'workflow-suspend',
          execution_revision: '9007199254740995',
          action_key: 'workflow-choice',
          response: {
            schema_id: 'application/json',
            canonical_json: JSON.stringify({ action: selected.id, response: reply })
          }
        }
      }
    })
  })

  it.each(['confirm', 'select'])(
    '%s卡有明确动作时表单提交不能隐式选择，也不显示通用提交',
    async (type) => {
      mocks.history.mockResolvedValueOnce({
        ...history('A'),
        pending_interactions: [waiting(card(type))]
      })
      mocks.submit.mockResolvedValue({ status: 'accepted', session_id: 'A' })
      await setup()
      await wrapper.get('.pending-card textarea').setValue('仍在编辑补充')
      await wrapper.get('.pending-card form').trigger('submit')
      await flushPromises()
      expect(mocks.submit).not.toHaveBeenCalled()
      expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '仍在编辑补充')
      expect(
        wrapper
          .get('.pending-card')
          .findAll('button')
          .map((button) => button.text())
      ).not.toContain('提交回复')
    }
  )

  it('工作流无actions的confirm文字输入保留原文，不增加选择标签', async () => {
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      pending_interactions: [
        waiting({ card_id: 'workflow-human-input', type: 'confirm', title: '请补充处理要求' })
      ]
    })
    mocks.submit.mockResolvedValue({ status: 'accepted', session_id: 'A' })
    const { input } = await setup()
    const reply = '  预约日期改为周五\n请保留原联系人  '
    await wrapper.get('.pending-card textarea').setValue(reply)
    await wrapper.get('.pending-card form').trigger('submit')
    await flushPromises()
    const body = mocks.submit.mock.calls[0]![0]
    expect(body.content).toEqual([{ type: 'text', text: reply }])
    expect(JSON.parse(body.hitl_response.workflow_input.response.canonical_json).response).toBe(
      reply
    )
    expect(input.props('modelValue')).toBe('未发送草稿')
  })

  it('普通补充待办即使含选择卡actions也保留原通用提交契约', async () => {
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      pending_interactions: [
        {
          execution_id: 'human-run',
          interaction_type: 'user_input',
          run_revision: '5',
          tool_wait: { action_id: 'human-action', generation: '1' },
          question: '补充任务要求',
          card: card()
        }
      ]
    })
    mocks.submit.mockResolvedValue({ status: 'accepted', session_id: 'A' })
    await setup()
    await wrapper.get('.pending-card textarea').setValue('保留普通补充')
    await click('提交回复')
    expect(mocks.submit.mock.calls[0]![0].hitl_response).toEqual({
      execution_id: 'human-run',
      run_revision: '5',
      human_input: { wait: { action_id: 'human-action', generation: '1' }, text: '保留普通补充' }
    })
    expect(mocks.submit.mock.calls[0]![0]).not.toHaveProperty('content')
  })

  it('选择回复UNKNOWN显式重试完整原body，新等待与普通消息草稿均保留', async () => {
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      pending_interactions: [waiting(card())]
    })
    mocks.submit.mockRejectedValueOnce(new TypeError('受理响应丢失'))
    const { input } = await setup()
    const reply = '退回后保留这段说明'
    await wrapper.get('.pending-card textarea').setValue(reply)
    await click('返回修改')
    const original = structuredClone(mocks.submit.mock.calls[0]![0])
    expect(original.content).toEqual([{ type: 'text', text: `已选择：返回修改\n${reply}` }])
    expect(JSON.parse(original.hitl_response.workflow_input.response.canonical_json)).toEqual({
      action: 'revise',
      response: reply
    })
    expect(wrapper.text()).toContain('本次回复受理结果尚未确认')
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', reply)
    expect(input.props('modelValue')).toBe('未发送草稿')
    expect(JSON.parse(sessionStorage.getItem('skillforge.chat-input:1:member-1')!).body).toEqual(
      original
    )

    const nextHistory = {
      ...history('A'),
      pending_interactions: [waiting({ ...card(), title: '下一次工作流等待' }, '8')]
    }
    mocks.history.mockResolvedValueOnce(nextHistory)
    await click('核对原回复受理')
    expect(mocks.submit).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('本次回复受理结果尚未确认')
    expect(wrapper.get('.pending-card h3').text()).toBe('下一次工作流等待')
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '')

    let finish!: (value: typeof nextHistory) => void
    mocks.history.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    mocks.submit.mockResolvedValueOnce({ status: 'accepted', session_id: 'A' })
    await click('重试原回复')
    expect(mocks.submit.mock.calls[1]![0]).toEqual(original)
    expect(sessionStorage.getItem('skillforge.chat-input:1:member-1')).toBeNull()
    expect(wrapper.text()).not.toContain('本次回复受理结果尚未确认')
    expect(wrapper.get('.pending-card h3').text()).toBe('下一次工作流等待')
    expect(wrapper.get('.pending-card textarea').element).toHaveProperty('value', '')
    expect(input.props('modelValue')).toBe('未发送草稿')
    finish(nextHistory)
    await flushPromises()
    expect(wrapper.get('.pending-card h3').text()).toBe('下一次工作流等待')
  })
})

describe('待办回复沿已确认会话目标派发', () => {
  const cases = [
    ['Agent', 'user_input'],
    ['Team', 'user_input'],
    ['Agent', 'tool_input'],
    ['Team', 'tool_input']
  ] as const
  function waiting(type: string) {
    return {
      execution_id: 'wait-run',
      interaction_type: type,
      run_revision: '9007199254740993',
      tool_wait: { action_id: 'wait-action', generation: '7' },
      question: '请补充说明',
      ...(type === 'tool_input'
        ? {
            card: {
              type: 'tool_input',
              title: '工具补参',
              tool_wait: { action_id: 'wait-action', generation: '7' },
              requests: [
                {
                  id: 'request-1',
                  message: '填写工具文本',
                  requested_schema: { type: 'object', properties: { text: { type: 'string' } } }
                }
              ]
            }
          }
        : {})
    }
  }
  async function reply(target: string, type: string) {
    mocks.detail.mockResolvedValue({
      session: { session_id: 'A', ...(target === 'Team' ? { team_id: 'team-202' } : {}) },
      end_user_id: '42',
      target_agent_id: target === 'Team' ? null : '101',
      closed: false
    })
    mocks.history.mockResolvedValueOnce({ ...history('A'), pending_interactions: [waiting(type)] })
    await setup()
    if (type === 'user_input') {
      await wrapper.get('.pending-card textarea').setValue('原补充文本')
      await wrapper.get('.pending-card form').trigger('submit')
    } else {
      const form = wrapper.getComponent(ToolInputForm)
      await form.get('textarea').setValue('原工具文本')
      await form.trigger('submit')
    }
    await flushPromises()
  }

  it.each(cases)('%s的%s回复携带显式目标与新client身份，保原wait/CAS', async (target, type) => {
    mocks.submit.mockResolvedValue({ status: 'accepted', session_id: 'A' })
    await reply(target, type)
    expect(mocks.submit).toHaveBeenCalledOnce()
    const body = mocks.submit.mock.calls[0]![0]
    expect(body).toMatchObject({
      session_id: 'A',
      ...(target === 'Team' ? { team_id: 'team-202' } : { agent_id: '101' }),
      client_message_id: expect.any(String),
      context: { end_user_id: '42' },
      hitl_response: {
        execution_id: 'wait-run',
        run_revision: '9007199254740993',
        [type === 'user_input' ? 'human_input' : 'tool_input']: {
          wait: { action_id: 'wait-action', generation: '7' }
        }
      }
    })
    expect(body).not.toHaveProperty(target === 'Team' ? 'agent_id' : 'team_id')
    expect(
      wrapper
        .findAllComponents(ElInput)
        .find((field) => field.props('placeholder') === '输入消息')!
        .props('modelValue')
    ).toBe('未发送草稿')
  })

  it.each(cases)(
    '%s的%s UNKNOWN按原body重试，GET新等待/Run终态不证明原回复受理',
    async (target, type) => {
      mocks.submit
        .mockRejectedValueOnce(new TypeError('受理响应丢失'))
        .mockResolvedValue({ status: 'accepted', session_id: 'A' })
      await reply(target, type)
      const original = mocks.submit.mock.calls[0]![0]
      const newer = waiting(type)
      newer.tool_wait.generation = '8'
      if (newer.card) newer.card.tool_wait.generation = '8'
      const nextHistory = {
        ...history('A'),
        session_id: 'A',
        pending_interactions: [newer],
        activities: [{ node_id: 'wait-run', node_type: 'agent_runtime', status: 'completed' }]
      }
      mocks.history.mockResolvedValueOnce(nextHistory)
      await wrapper
        .findAll('button')
        .find((button) => button.text() === '核对原回复受理')!
        .trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('本次回复受理结果尚未确认')
      let finish!: (value: typeof nextHistory) => void
      mocks.history.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      await wrapper
        .findAll('button')
        .find((button) => button.text() === '重试原回复')!
        .trigger('click')
      await flushPromises()
      expect(mocks.submit.mock.calls[1]![0]).toBe(original)
      expect(wrapper.text()).not.toContain('本次回复受理结果尚未确认')
      if (type === 'tool_input')
        expect(wrapper.getComponent(ToolInputForm).props('pending').tool_wait?.generation).toBe('8')
      else expect(wrapper.find('.pending-card').exists()).toBe(true)
      expect(
        wrapper
          .findAllComponents(ElInput)
          .find((field) => field.props('placeholder') === '输入消息')!
          .props('modelValue')
      ).toBe('未发送草稿')
      finish(nextHistory)
      await flushPromises()
      expect(
        type === 'tool_input'
          ? wrapper.getComponent(ToolInputForm).props('pending').tool_wait?.generation
          : wrapper.find('.pending-card').exists()
      ).toBe(type === 'tool_input' ? '8' : true)
    }
  )

  it('human回复的精确user历史可只读确认，普通composer草稿保持', async () => {
    mocks.submit.mockRejectedValueOnce(new TypeError('受理响应丢失'))
    await reply('Agent', 'user_input')
    const original = mocks.submit.mock.calls[0]![0]
    mocks.history.mockResolvedValueOnce({
      ...history('A'),
      session_id: 'A',
      messages: [
        {
          role: 'user',
          message_id: original.client_message_id,
          content: '原补充文本',
          metadata: {}
        }
      ]
    })
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '核对原回复受理')!
      .trigger('click')
    await flushPromises()
    expect(mocks.submit).toHaveBeenCalledOnce()
    expect(wrapper.text()).not.toContain('本次回复受理结果尚未确认')
    expect(wrapper.find('.pending-card').exists()).toBe(false)
    expect(
      wrapper
        .findAllComponents(ElInput)
        .find((field) => field.props('placeholder') === '输入消息')!
        .props('modelValue')
    ).toBe('未发送草稿')
  })

  it.each(cases)('%s的%s明确拒绝保留回复草稿和原等待', async (target, type) => {
    mocks.submit.mockRejectedValueOnce(
      new HttpClientError({ status: 422, code: 'VALIDATION_ERROR', userMessage: '明确拒绝' })
    )
    await reply(target, type)
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({
      ...(target === 'Team' ? { team_id: 'team-202' } : { agent_id: '101' }),
      client_message_id: expect.any(String)
    })
    if (type === 'user_input')
      expect((wrapper.get('.pending-card textarea').element as HTMLTextAreaElement).value).toBe(
        '原补充文本'
      )
    else
      expect(
        wrapper.getComponent(ToolInputForm).get<HTMLTextAreaElement>('textarea').element.value
      ).toBe('原工具文本')
    expect(wrapper.text()).toContain(type === 'user_input' ? '请补充说明' : '工具补参')
  })
})
