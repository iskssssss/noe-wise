import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { ElButton, ElSelect } from 'element-plus'
import { HttpClientError } from '@skillforge/shared/utils/http'
import { clearFeedback } from '@skillforge/shared/feedback'
import { confirmPageLeave } from '@skillforge/shared/admin'
import { createPermissionDirective } from '@skillforge/shared/directives/permission'
import WorkflowTestPanel from './WorkflowTestPanel.vue'
import type {
  WorkflowTestOptions,
  WorkflowTestReceipt,
  WorkflowTestSource
} from '../../api/workflowTests'

const mocks = vi.hoisted(() => ({
  options: vi.fn(),
  testHistory: vi.fn(),
  create: vi.fn(),
  byRequest: vi.fn(),
  get: vi.fn(),
  close: vi.fn(),
  replyReceipt: vi.fn(),
  submit: vi.fn(),
  history: vi.fn(),
  trace: vi.fn()
}))
vi.mock('../../api', () => ({
  authSessionKey: 'test.auth.session',
  api: {
    workflowTests: {
      options: mocks.options,
      history: mocks.testHistory,
      create: mocks.create,
      byRequest: mocks.byRequest,
      get: mocks.get,
      close: mocks.close,
      replyReceipt: mocks.replyReceipt
    },
    chat: { submit: mocks.submit, history: mocks.history },
    trajectories: { detail: mocks.trace }
  }
}))
vi.mock('@skillforge/shared/components/CodeEditor.vue', () => ({
  default: {
    props: ['modelValue', 'label', 'readonly'],
    emits: ['update:modelValue'],
    template:
      '<textarea :aria-label="label" :value="modelValue" :readonly="readonly" @input="$emit(\'update:modelValue\', $event.target.value)" />'
  }
}))
vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn()
}))

const recommended = {
  maxBusinessModelCalls: 4,
  maxToolCalls: 8,
  maxKnowledgeCalls: 8,
  maxTotalTokens: 16000,
  maxWallTimeSeconds: 120
}
function options(
  source: WorkflowTestSource = { kind: 'draft', draftRevision: 7 }
): WorkflowTestOptions {
  return {
    source: {
      kind: source.kind,
      workflowId: 'flow',
      draftRevision: source.kind === 'draft' ? source.draftRevision : null,
      definitionVersionId: source.kind === 'publication' ? source.definitionVersionId : null,
      hash: source.kind === 'draft' ? 'draft-' + source.draftRevision : 'published-hash'
    },
    inputSchema: {
      type: 'object',
      properties: {
        user_input: { type: 'string', title: '消息来源', default: '默认测试消息' },
        customer: { type: 'string', title: '客户名称', default: '测试客户' },
        count: { type: 'integer', title: '处理数量', default: 0, minimum: 0, maximum: 100 },
        urgent: { type: 'boolean', title: '紧急处理', default: false }
      },
      required: ['user_input', 'count']
    },
    configSchema: [{ key: 'enabled', type: 'boolean', label: '启用', default: false }],
    capabilitySlots: [],
    budget: { recommended, maximum: { ...recommended, maxTotalTokens: 64000 } },
    restrictions: [
      '仅 TEST 环境的只读 MCP 工具及基础平台工具（时间、计算、日期转换、JSON、文本模板）；禁止脚本、异步任务、嵌套和 Agent 委派'
    ],
    costNotice: '模型和知识调用按实际用量计费。工具声明只读不构成物理沙箱。'
  }
}
function receipt(fields: Partial<WorkflowTestReceipt> = {}): WorkflowTestReceipt {
  return {
    testSessionId: 'test:1',
    requestId: 'request-fixed',
    status: 'ready',
    source: options().source,
    sessionId: 'session:1',
    agentId: 'agent:1',
    endUserId: 'user:1',
    initialInputId: 'initial:1',
    initialMessage: '后端冻结原文🙂',
    expiresAt: '2026-10-24T12:00:00Z',
    runId: null,
    runStatus: null,
    closeStatus: 'open',
    blockingReason: null,
    ...fields
  }
}
const wrappers: VueWrapper[] = []
const scrollIntoView = HTMLElement.prototype.scrollIntoView
const permissions = ref(['foundation.workflows.create', 'foundation.workflows.update'])
function render(props: Record<string, unknown> = {}) {
  const wrapper = mount(WorkflowTestPanel, {
    props: {
      modelValue: true,
      workflowId: 'flow',
      draftRevision: 7,
      dirty: false,
      publications: [{ id: 'pub:1', label: '发布版本 1' }],
      ...props
    },
    attachTo: document.body,
    global: {
      directives: { permission: createPermissionDirective(() => permissions) },
      stubs: {
        RouterLink: {
          props: ['to'],
          template: '<a :href="to.path" :data-root="to.query.root_input_id"><slot /></a>'
        }
      }
    }
  })
  wrappers.push(wrapper)
  return wrapper
}
function dom() {
  return new DOMWrapper(document.body)
}
function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAllComponents(ElButton).find((item) => item.text() === text)
  if (!found) throw Error('按钮不存在：' + text)
  return found
}
async function expectCleanLeave() {
  const leaving = confirmPageLeave()
  await flushPromises()
  const modal = document.querySelector('.el-message-box')
  try {
    expect(modal).toBeNull()
  } finally {
    // 负控失败时也完成真实确认，避免 pending 污染其他用例。
    if (modal)
      await dom()
        .findAll('.el-message-box__btns button')
        .find((item) => item.text() === '继续编辑')!
        .trigger('click')
    await leaving
  }
  expect(await leaving).toBe(true)
  const unload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(unload)
  expect(unload.defaultPrevented).toBe(false)
}
function select(wrapper: VueWrapper, name: string) {
  const found = wrapper
    .findAllComponents(ElSelect)
    .find((item) => item.find(`input[aria-label="${name}"]`).exists())
  if (!found) throw Error('选择器不存在：' + name)
  return found
}
beforeEach(() => {
  vi.resetAllMocks()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  permissions.value = ['foundation.workflows.create', 'foundation.workflows.update']
  sessionStorage.clear()
  localStorage.setItem('test.auth.session', 'actor')
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(
    'request-fixed' as ReturnType<typeof crypto.randomUUID>
  )
  mocks.options.mockImplementation(async (_workflow, source) => options(source))
  mocks.testHistory.mockResolvedValue({ items: [], nextBeforeId: null })
  mocks.create.mockResolvedValue(receipt())
  mocks.get.mockResolvedValue(receipt({ status: 'running', runId: 'run:1', runStatus: 'running' }))
  mocks.byRequest.mockResolvedValue(receipt())
  mocks.close.mockResolvedValue(receipt({ closeStatus: 'cancelling', status: 'cancelling' }))
  mocks.replyReceipt.mockResolvedValue(undefined)
  mocks.submit.mockResolvedValue({ session_id: 'session:1', status: 'accepted' })
  mocks.history.mockResolvedValue({
    session_id: 'session:1',
    event_cursor: null,
    messages: [],
    pending_interactions: [],
    collaboration: {}
  })
  mocks.trace.mockResolvedValue({
    termination: null,
    summary: { session_id: 'session:1' },
    usage_summary: {
      calls: 1,
      tokens: null,
      prompt_tokens: null,
      completion_tokens: null,
      amount_by_currency: {},
      unknown_usage_calls: 1,
      cost_coverage: {
        status: 'UNKNOWN',
        total_events: 0,
        priced_events: 0,
        unconfirmed_events: 0,
        missing_model_attempts: 1
      }
    },
    diagnostics: {}
  })
})
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  clearFeedback()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
  HTMLElement.prototype.scrollIntoView = scrollIntoView
})

describe('重新登录后的工作流测试历史', () => {
  const item = {
    testSessionId: 'test:1',
    sourceKind: 'draft',
    draftRevision: 7,
    definitionVersionId: null,
    initialMessage: '原测试消息',
    status: 'closed',
    createdAt: '2026-11-20T00:00:00Z'
  }
  it('分页选择原记录只读取原测试，保留新建表单且不再次发送', async () => {
    mocks.testHistory
      .mockResolvedValueOnce({ items: [item], nextBeforeId: 'test:1' })
      .mockResolvedValueOnce({
        items: [{ ...item, testSessionId: 'test:0', initialMessage: '更早测试' }],
        nextBeforeId: null
      })
    mocks.get.mockResolvedValue(
      receipt({ status: 'closed', closeStatus: 'closed', runId: 'run:1', runStatus: 'completed' })
    )
    const wrapper = render()
    await flushPromises()
    await dom().get('[aria-label="测试消息"]').setValue('尚未提交的新输入')
    await button(wrapper, '测试历史').trigger('click')
    await flushPromises()
    await button(wrapper, '更早的测试').trigger('click')
    await flushPromises()
    expect(mocks.testHistory).toHaveBeenLastCalledWith('flow', 'test:1', { silent: true })
    await dom().get('[aria-label="查看测试：原测试消息"]').trigger('click')
    await flushPromises()
    expect(mocks.get).toHaveBeenCalledWith('test:1', expect.any(Object))
    expect(mocks.history).toHaveBeenCalledWith('session:1')
    expect(dom().text()).toContain('已关闭')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(mocks.close).not.toHaveBeenCalled()
    await button(wrapper, '开始新测试').trigger('click')
    await flushPromises()
    expect((dom().get('[aria-label="测试消息"]').element as HTMLTextAreaElement).value).toBe(
      '尚未提交的新输入'
    )
  })
  it('重选当前已关闭记录时保留原结果，只查询一次测试状态', async () => {
    mocks.testHistory.mockResolvedValue({ items: [item], nextBeforeId: null })
    mocks.get.mockResolvedValue(
      receipt({ status: 'closed', closeStatus: 'closed', runId: 'run:1', runStatus: 'completed' })
    )
    const result = {
      session_id: 'session:1',
      messages: [{ message_id: 'answer:1', role: 'assistant', content: '原测试结果' }],
      pending_interactions: []
    }
    mocks.history.mockResolvedValue(result)
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '测试历史').trigger('click')
    await flushPromises()
    await dom().get('[aria-label="查看测试：原测试消息"]').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('原测试结果')

    let finish!: (value: typeof result) => void
    mocks.history.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    mocks.get.mockClear()
    await button(wrapper, '测试历史').trigger('click')
    await flushPromises()
    await dom().get('[aria-label="查看测试：原测试消息"]').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('原测试结果')
    expect(dom().text()).not.toContain('尚无公开消息记录')
    expect(mocks.get).toHaveBeenCalledTimes(1)
    finish(result)
    await flushPromises()
    expect(dom().text()).toContain('原测试结果')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('历史尚无Run回执时保留未知，不提供补发初始输入入口', async () => {
    mocks.testHistory.mockResolvedValue({
      items: [{ ...item, status: 'ready' }],
      nextBeforeId: null
    })
    mocks.get.mockResolvedValue(receipt())
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '测试历史').trigger('click')
    await flushPromises()
    await dom().get('[aria-label="查看测试：原测试消息"]').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('结果尚未确认')
    expect(dom().text()).not.toContain('开始已创建的测试')
    expect(mocks.trace).not.toHaveBeenCalled()
    expect(dom().find('.test-trace-link').exists()).toBe(false)
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('已关闭失败测试显示权威终止原因，保留已投递正文且不重放', async () => {
    mocks.testHistory.mockResolvedValue({ items: [item], nextBeforeId: null })
    mocks.get.mockResolvedValue(
      receipt({ status: 'closed', closeStatus: 'closed', runId: 'run:1', runStatus: 'failed' })
    )
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      messages: [{ message_id: 'failed:1', role: 'assistant', content: '原通用失败说明' }],
      pending_interactions: []
    })
    const originalTrace = await mocks.trace()
    mocks.trace.mockResolvedValue({
      ...originalTrace,
      termination: {
        run_id: 'run:1',
        reason_code: 'workflow_output_schema_rejected',
        business_model_attempts: '0',
        tool_attempts: '4',
        auxiliary_model_attempts: '0',
        budget_failure: null
      }
    })
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '测试历史').trigger('click')
    await flushPromises()
    await dom().get('[aria-label="查看测试：原测试消息"]').trigger('click')
    await flushPromises()
    const notice = dom().get('[aria-label="执行终止原因"]')
    expect(notice.text()).toContain('工作流输出与声明的格式不一致')
    expect(notice.text()).toContain('输出 Schema、导出字段及节点输出')
    expect(notice.text()).toContain('先核对已执行的操作')
    expect(dom().text()).toContain('原通用失败说明')
    expect(dom().text()).toContain('已关闭')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(mocks.close).not.toHaveBeenCalled()
    await button(wrapper, '开始新测试').trigger('click')
    await flushPromises()
    expect(dom().find('[aria-label="执行终止原因"]').exists()).toBe(false)
  })
  it('历史读取失败不伪装为空态，重试可恢复', async () => {
    mocks.testHistory.mockRejectedValueOnce(new Error('历史读取失败'))
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '测试历史').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('历史读取失败')
    expect(dom().text()).not.toContain('还没有测试记录')
    await button(wrapper, '刷新历史').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('还没有测试记录')
  })
  it('身份切换后丢弃旧历史查询结果', async () => {
    let finish!: (value: unknown) => void
    mocks.testHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '测试历史').trigger('click')
    localStorage.setItem('test.auth.session', 'other')
    await wrapper.setProps({ identityVersion: 2 })
    finish({ items: [item], nextBeforeId: null })
    await flushPromises()
    expect(dom().text()).not.toContain('原测试消息')
    expect(mocks.get).not.toHaveBeenCalled()
  })
})

describe('工作流公开输出与执行终态', () => {
  function restoreTest(runStatus = 'completed') {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    mocks.get.mockResolvedValue(receipt({ status: runStatus, runId: 'run:1', runStatus }))
  }
  it('执行结果未知时保留原测试核对入口，不显示运行中或承诺继续执行', async () => {
    restoreTest('suspended')
    mocks.get.mockResolvedValue(
      receipt({
        status: 'uncertain',
        runId: 'run:1',
        runStatus: 'suspended',
        blockingReason: '执行结果尚未确认。请查看执行追踪核实原调用，不要重复发起测试。'
      })
    )
    const wrapper = render()
    await flushPromises()
    expect(dom().text()).toContain('已保存草稿 · 修订 7 · 结果待核实')
    expect(dom().text()).toContain('请查看执行追踪核实原调用，不要重复发起测试')
    expect(dom().text()).not.toContain('关闭面板后测试仍会继续')
    expect(dom().text()).not.toContain('本次执行已结束')
    expect(button(wrapper, '取消并关闭测试').exists()).toBe(true)
    expect(dom().text()).not.toContain('开始新测试')
    expect(dom().find('.test-trace-link').attributes('data-root')).toBe('initial:1')

    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(mocks.get).toHaveBeenLastCalledWith('test:1', expect.anything())
    expect(dom().text()).toContain('结果待核实')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()

    mocks.get.mockResolvedValue(
      receipt({ status: 'completed', runId: 'run:1', runStatus: 'completed' })
    )
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('本次执行已结束')
    expect(dom().text()).not.toContain('结果待核实')
    expect(dom().text()).not.toContain('请查看执行追踪核实原调用')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it.each(['completed', 'failed', 'cancelled', 'terminated'])(
    '%s 后停止运行轮询，关闭仍保留原测试身份与历史',
    async (runStatus) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      restoreTest(runStatus)
      const wrapper = render()
      await flushPromises()
      const reads = mocks.get.mock.calls.length
      expect(dom().text()).toContain('本次执行已结束')
      expect(dom().text()).not.toContain('关闭面板后测试仍会继续')
      await vi.advanceTimersByTimeAsync(3000)
      await flushPromises()
      expect(mocks.get).toHaveBeenCalledTimes(reads)
      mocks.close.mockResolvedValue(receipt({ status: 'closed', runStatus, closeStatus: 'closed' }))
      await button(wrapper, '关闭测试并保留记录').trigger('click')
      await flushPromises()
      expect(mocks.close).toHaveBeenCalledWith('test:1', { silent: true })
      expect(button(wrapper, '开始新测试').exists()).toBe(true)
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.submit).not.toHaveBeenCalled()
    }
  )
  it.each([
    { content: '{}', empty: true },
    {
      content: JSON.stringify({
        messages: [{ role: 'assistant', content: '**中文巡检结果**' }],
        total: 3
      }),
      empty: false
    },
    { content: JSON.stringify({ total: 3 }), empty: false }
  ])('公开输出保留完整JSON并展示消息或空结果指引：$content', async ({ content, empty }) => {
    restoreTest()
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      messages: [
        { message_id: 'answer:1', role: 'assistant', content, created_at: '2026-11-20T00:00:00Z' }
      ],
      pending_interactions: []
    })
    render()
    await flushPromises()
    expect(dom().text()).toContain('工作流输出')
    expect(dom().text().includes('此版本返回了空对象')).toBe(empty)
    expect(dom().get<HTMLTextAreaElement>('[aria-label="工作流完整输出"]').element.value).toBe(
      JSON.stringify(JSON.parse(content), null, 2)
    )
    if (content.includes('messages')) {
      expect(
        dom()
          .findAll('strong')
          .some((item) => item.text() === '中文巡检结果')
      ).toBe(true)
      expect(dom().get('article details').attributes('open')).toBeUndefined()
    } else expect(dom().get('article details').attributes('open')).toBeDefined()
  })
  it('历史输出展示信息卡字段与安全链接，菜单不恢复为可重复提交按钮', async () => {
    restoreTest()
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      pending_interactions: [],
      messages: [
        {
          message_id: 'card:1',
          role: 'assistant',
          content: JSON.stringify({
            messages: [
              {
                role: 'assistant',
                content: '请选择',
                card: { type: 'select', actions: [{ id: 'again', label: '再次执行' }] }
              },
              {
                role: 'assistant',
                content: '',
                card: {
                  type: 'info',
                  title: '巡检结果',
                  body: '**已完成**',
                  fields: [
                    { label: '数量', value: 0 },
                    { label: '通过', value: false },
                    { label: '明细', value: { count: 1 } }
                  ],
                  actions: [
                    { type: 'link', label: '查看记录', url: 'https://example.invalid/record' },
                    { type: 'link', label: '危险链接', url: 'javascript:alert(1)' },
                    { type: 'submit', label: '再次执行' }
                  ]
                }
              }
            ]
          })
        }
      ]
    })
    render()
    await flushPromises()
    const card = dom().get('[aria-label="展示卡片"]')
    expect(card.text()).toContain('巡检结果')
    expect(card.findAll('dd').map((item) => item.text())).toEqual(['0', 'false', '{"count":1}'])
    expect(card.get('strong').text()).toBe('已完成')
    expect(card.findAll('a')).toHaveLength(1)
    expect(card.get('a').attributes('href')).toBe('https://example.invalid/record')
    expect(
      dom()
        .findAll('button')
        .some((button) => button.text() === '再次执行')
    ).toBe(false)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('完整输出保留原始 JSON 中的小数和大整数', async () => {
    restoreTest()
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      pending_interactions: [],
      messages: [
        {
          message_id: 'precise:1',
          role: 'assistant',
          content: '{"amount":999.9999999999999999,"detail":{"serial":9007199254740993}}'
        }
      ]
    })
    render()
    await flushPromises()
    const output = dom().get<HTMLTextAreaElement>('[aria-label="工作流完整输出"]').element.value
    expect(output).toContain('"amount": 999.9999999999999999')
    expect(output).toContain('"serial": 9007199254740993')
  })

  it('普通助手正文继续按Markdown显示', async () => {
    restoreTest('failed')
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      messages: [
        {
          message_id: 'answer:1',
          role: 'assistant',
          content: '测试**未完成**，请检查配置。',
          created_at: '2026-11-20T00:00:00Z'
        }
      ],
      pending_interactions: []
    })
    render()
    await flushPromises()
    expect(dom().text()).toContain('测试未完成，请检查配置。')
    expect(dom().find('[aria-label="工作流完整输出"]').exists()).toBe(false)
  })
  it('原按钮回复没有文字时保留记录并区别初始测试输入', async () => {
    restoreTest()
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      messages: [
        { message_id: 'initial:1', role: 'user', content: '开始确认巡检' },
        { message_id: 'reply:1', role: 'user', content: '' }
      ],
      pending_interactions: []
    })
    render()
    await flushPromises()
    const records = dom().findAll('[aria-label="测试消息记录"] article')
    expect(records).toHaveLength(2)
    expect(records[0]!.text()).toContain('测试输入')
    expect(records[1]!.text()).toContain('待办回复')
    expect(records[1]!.text()).toContain('此条交互未附加文字')
    expect(mocks.submit).not.toHaveBeenCalled()
  })
})

describe('原测试消息历史按需续页', () => {
  function restoreTest(status = 'completed') {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    mocks.get.mockResolvedValue(receipt({ status, runId: 'run:1', runStatus: status }))
  }
  function page(
    first: number,
    last: number,
    hasMore: boolean,
    cursor?: string,
    pendingTitle?: string
  ) {
    return {
      session_id: 'session:1',
      event_cursor: null,
      has_more: hasMore,
      next_before_message_id: cursor,
      messages: Array.from({ length: last - first + 1 }, (_, index) => ({
        message_id: `message:${first + index}`,
        role: 'user',
        content: `历史消息${first + index}`,
        created_at: '2026-10-29T00:00:00Z'
      })),
      pending_interactions: pendingTitle
        ? [
            {
              interaction_type: 'workflow_input',
              execution_id: 'run:1',
              card: { card_id: pendingTitle, type: 'form', title: pendingTitle }
            }
          ]
        : [],
      collaboration: {}
    }
  }
  it.each([false, true])(
    '关闭后新窗口与旧消息不相交时采用可续页的新窗口，旧空=%s',
    async (empty) => {
      restoreTest()
      mocks.history.mockResolvedValueOnce(empty ? page(1, 0, false) : page(1, 10, false))
      const wrapper = render()
      await flushPromises()
      expect(document.querySelectorAll('.el-message')).toHaveLength(0)
      await wrapper.setProps({ modelValue: false })
      mocks.history.mockResolvedValueOnce(page(21, 50, true, 'message:21'))
      await wrapper.setProps({ modelValue: true })
      await flushPromises()
      const latest = dom().findAll('[aria-label="测试消息记录"] article')
      expect(latest).toHaveLength(30)
      expect(latest[0]!.text()).toContain('历史消息21')
      expect(document.querySelectorAll('.el-message')).toHaveLength(empty ? 0 : 1)
      if (!empty)
        expect(document.querySelector('.el-message')?.textContent).toContain('已更新为最新消息')
      mocks.history.mockResolvedValueOnce(page(1, 20, false))
      await button(wrapper, '加载较早测试消息').trigger('click')
      await flushPromises()
      expect(mocks.history).toHaveBeenLastCalledWith('session:1', 'message:21')
      const all = dom().findAll('[aria-label="测试消息记录"] article')
      expect(all).toHaveLength(50)
      expect(all.map((item) => item.find('div.markdown-content').text())).toEqual(
        Array.from({ length: 50 }, (_, index) => `历史消息${index + 1}`)
      )
      expect(dom().findAll('[aria-label="测试消息记录"] button')).toHaveLength(0)
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.submit).not.toHaveBeenCalled()
      expect(mocks.close).not.toHaveBeenCalled()
    }
  )
  it('较早页失败保留原游标，刷新合并消息并保留最早页游标与最新待办', async () => {
    restoreTest()
    mocks.history.mockResolvedValueOnce(page(61, 90, true, 'message:61', '当前待办'))
    const wrapper = render()
    await flushPromises()
    expect(dom().findAll('[aria-label="测试消息记录"] article')).toHaveLength(30)
    mocks.history.mockRejectedValueOnce(new Error('较早消息读取失败'))
    await button(wrapper, '加载较早测试消息').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('较早消息读取失败')
    expect(dom().findAll('[aria-label="测试消息记录"] article')).toHaveLength(30)
    expect(mocks.history).toHaveBeenLastCalledWith('session:1', 'message:61')
    mocks.history.mockResolvedValueOnce(page(31, 60, true, 'message:31', '旧页过期待办'))
    await button(wrapper, '加载较早测试消息').trigger('click')
    await flushPromises()
    expect(mocks.history).toHaveBeenLastCalledWith('session:1', 'message:61')
    expect(dom().findAll('[aria-label="测试消息记录"] article')).toHaveLength(60)
    expect(dom().text()).toContain('当前待办')
    expect(dom().text()).not.toContain('旧页过期待办')
    mocks.history.mockResolvedValueOnce(page(62, 91, true, 'message:62', '刷新后的待办'))
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    const messages = dom().findAll('[aria-label="测试消息记录"] article')
    expect(messages).toHaveLength(61)
    expect(messages[0]!.text()).toContain('历史消息31')
    expect(messages.at(-1)!.text()).toContain('历史消息91')
    expect(dom().text()).toContain('刷新后的待办')
    expect(dom().text()).not.toContain('当前待办')
    mocks.history.mockResolvedValueOnce(page(1, 30, false))
    await button(wrapper, '加载较早测试消息').trigger('click')
    await flushPromises()
    expect(mocks.history).toHaveBeenLastCalledWith('session:1', 'message:31')
    expect(dom().findAll('[aria-label="测试消息记录"] article')).toHaveLength(91)
    expect(dom().findAll('[aria-label="测试消息记录"] button')).toHaveLength(0)
    mocks.history.mockResolvedValueOnce(page(63, 92, true, 'message:63', '最终待办'))
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(dom().findAll('[aria-label="测试消息记录"] article')).toHaveLength(92)
    expect(dom().findAll('[aria-label="测试消息记录"] button')).toHaveLength(0)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(mocks.close).not.toHaveBeenCalled()
  })
  it.each(['close', 'source'] as const)(
    '较早页在%s后迟到不能覆盖重新读取的当前历史或待办',
    async (change) => {
      restoreTest()
      mocks.history.mockResolvedValueOnce(page(2, 31, true, 'message:2', '原待办'))
      const wrapper = render()
      await flushPromises()
      let finish!: (value: ReturnType<typeof page>) => void
      mocks.history.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      await button(wrapper, '加载较早测试消息').trigger('click')
      await flushPromises()
      mocks.history.mockResolvedValueOnce(page(3, 32, true, 'message:3', '重新读取的待办'))
      if (change === 'close') {
        await wrapper.setProps({ modelValue: false })
        await wrapper.setProps({ modelValue: true })
      } else await wrapper.setProps({ draftRevision: 8 })
      await flushPromises()
      finish(page(1, 1, false, undefined, '迟到页的过期待办'))
      await flushPromises()
      const messages = dom().findAll('[aria-label="测试消息记录"] article')
      expect(messages).toHaveLength(31)
      expect(messages[0]!.text()).toContain('历史消息2')
      expect(messages.at(-1)!.text()).toContain('历史消息32')
      expect(dom().text()).toContain('重新读取的待办')
      expect(dom().text()).not.toContain('迟到页的过期待办')
      expect(button(wrapper, '加载较早测试消息').props('disabled')).toBe(false)
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.submit).not.toHaveBeenCalled()
      expect(mocks.close).not.toHaveBeenCalled()
    }
  )
  it('运行中较早页读取越过原轮询时点，结束后继续安排原测试状态轮询', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    restoreTest('running')
    mocks.history.mockResolvedValueOnce(page(2, 31, true, 'message:2'))
    const wrapper = render()
    await flushPromises()
    let finish!: (value: ReturnType<typeof page>) => void
    mocks.history.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    await button(wrapper, '加载较早测试消息').trigger('click')
    await vi.advanceTimersByTimeAsync(3000)
    expect(mocks.get).toHaveBeenCalledTimes(1)
    finish(page(1, 1, false))
    await flushPromises()
    mocks.history.mockResolvedValueOnce(page(3, 32, true, 'message:3'))
    await vi.advanceTimersByTimeAsync(2999)
    expect(mocks.get).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()
    expect(mocks.get).toHaveBeenCalledTimes(2)
    expect(mocks.get).toHaveBeenLastCalledWith('test:1', expect.objectContaining({ silent: true }))
    expect(dom().findAll('[aria-label="测试消息记录"] article')).toHaveLength(32)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(mocks.close).not.toHaveBeenCalled()
  })
})

describe('真实Workflow测试面板边界', () => {
  it('测试安装参数保留无法精确提交的金额，修正前不创建或运行测试', async () => {
    const value = options()
    value.configSchema = [{ key: 'threshold', type: 'number', label: '复核金额', required: true }]
    mocks.options.mockResolvedValue(value)
    render()
    await flushPromises()
    const input = dom().get<HTMLInputElement>('input[aria-label="安装参数 复核金额"]')
    const original = '999.9999999999999999'
    await input.setValue(original)
    await input.trigger('blur')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(dom().text()).toContain('复核金额无法精确提交'))
    expect(input.element.value).toBe(original)
    await input.setValue('999.99')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create.mock.calls[0]![0].config).toEqual({ threshold: 999.99 })
  })
  it('测试参数显示数值范围且保留默认值', async () => {
    const wrapper = render()
    await flushPromises()
    expect(dom().text()).toContain('最小值 0 · 最大值 100')
    const input = dom().get<HTMLInputElement>('input[aria-label="处理数量"]')
    expect(input.element.value).toBe('0')
    expect(document.getElementById(input.attributes('aria-describedby')!)?.textContent).toContain(
      '最大值 100'
    )
    await button(wrapper, 'JSON 输入').trigger('click')
    await flushPromises()
    expect(
      dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]').element.value
    ).toContain('"count": 0')
  })
  it('未修改默认表单或仅切换JSON模式不拦截真实离页，改回原消息也恢复干净', async () => {
    const wrapper = render()
    await flushPromises()
    await expectCleanLeave()
    await button(wrapper, 'JSON 输入').trigger('click')
    await flushPromises()
    await expectCleanLeave()
    await dom().get('textarea[aria-label="测试消息"]').setValue('修改消息')
    await dom().get('textarea[aria-label="测试消息"]').setValue('默认测试消息')
    await expectCleanLeave()
  })

  it.each(['参数', '安装配置', '预算', 'JSON'])(
    '空消息下修改%s受到真实离页与刷新保护，取消离开保留内容',
    async (field) => {
      mocks.options.mockImplementation(async (_workflow, source) => {
        const value = options(source)
        value.inputSchema = {
          type: 'object',
          properties: { customer: { type: 'string', title: '客户名称', default: '原客户' } }
        }
        value.configSchema = [{ key: 'note', type: 'string', label: '说明', default: '原说明' }]
        return value
      })
      const wrapper = render()
      await flushPromises()
      if (field === 'JSON') {
        await button(wrapper, 'JSON 输入').trigger('click')
        await dom().get('textarea[aria-label="测试参数 JSON"]').setValue('{"customer":"新客户"}')
      } else
        await dom()
          .get(
            field === '参数'
              ? 'input[aria-label="客户名称"]'
              : field === '安装配置'
                ? 'input[aria-label="安装参数 说明"]'
                : 'input[aria-label="Token 总量上限"]'
          )
          .setValue(field === '预算' ? 17000 : '新内容')
      const unload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unload)
      expect(unload.defaultPrevented).toBe(true)
      const leaving = confirmPageLeave()
      await flushPromises()
      expect(document.querySelector('.el-message-box')?.textContent).toContain(
        '当前页面有未保存内容'
      )
      await dom()
        .findAll('.el-message-box__btns button')
        .find((item) => item.text() === '继续编辑')!
        .trigger('click')
      expect(await leaving).toBe(false)
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.submit).not.toHaveBeenCalled()
      await wrapper.setProps({ modelValue: false })
      await wrapper.setProps({ modelValue: true })
      await flushPromises()
      const retained = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(retained)
      expect(retained.defaultPrevented).toBe(true)
    }
  )

  it('唯一必选能力自动填充不算修改，改选能力受保护而恢复默认后干净', async () => {
    const candidates = ['one', 'two'].map((id) => ({
      capability: { type: 'TOOL' as const, capabilityId: 'tool', versionId: id },
      toolDeploymentId: id,
      toolDeploymentRevision: 1,
      knowledgeRevision: null,
      label: id
    }))
    mocks.options.mockImplementation(async (_workflow, source) => ({
      ...options(source),
      capabilitySlots: [
        { slot: 'tool', type: 'tool', required: true, candidates: candidates.slice(0, 1) }
      ]
    }))
    const wrapper = render()
    await flushPromises()
    const original = select(wrapper, '测试能力 tool').props('modelValue')
    await expectCleanLeave()
    mocks.options.mockImplementation(async (_workflow, source) => ({
      ...options(source),
      capabilitySlots: [{ slot: 'tool', type: 'tool', required: true, candidates }]
    }))
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    const picker = select(wrapper, '测试能力 tool')
    const second = picker
      .findAllComponents({ name: 'ElOption' })
      .find((option) => option.props('label') === 'two')!
    picker.vm.$emit('update:modelValue', second.props('value'))
    await flushPromises()
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    picker.vm.$emit('update:modelValue', original)
    await flushPromises()
    await expectCleanLeave()
  })

  it('其他来源缓存草稿也保护离页，来源切回与重读不覆盖编辑基线', async () => {
    mocks.options.mockImplementation(async (_workflow, source) => {
      const value = options(source)
      value.inputSchema = { type: 'object', properties: {} }
      return value
    })
    const wrapper = render()
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('草稿A')
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'draft')
    await flushPromises()
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '草稿A'
    )
    await wrapper.setProps({ draftRevision: 8 })
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('')
    await expectCleanLeave()
  })

  it('JSON仅格式与键顺序变化不算修改，无效JSON受保护，改回实际默认值即干净', async () => {
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    const json = dom().get('textarea[aria-label="测试参数 JSON"]')
    await json.setValue('{ "urgent": false, "count": 0, "customer": "测试客户" }')
    await expectCleanLeave()
    await json.setValue('{')
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    await json.setValue('{"customer":"测试客户","count":0,"urgent":false}')
    await expectCleanLeave()
  })

  it('重新打开测试时保留显式空 JSON 对象，不补回被删除的可选默认值', async () => {
    mocks.options.mockImplementation(async (_workflow, source) => {
      const value = options(source)
      value.inputSchema = {
        type: 'object',
        properties: { customer: { type: 'string', default: '默认客户' } }
      }
      return value
    })
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    const json = () => dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]')
    expect(JSON.parse(json().element.value)).toEqual({ customer: '默认客户' })
    await json().setValue('{}')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(json().element.value).toBe('{}')
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'draft')
    await flushPromises()
    expect(json().element.value).toBe('{}')
    await dom().get('textarea[aria-label="测试消息"]').setValue('核对缺省参数')
    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({})
  })

  it('JSON 中删除的默认参数在切回字段、重开和切换来源后仍缺省', async () => {
    mocks.options.mockImplementation(async (_workflow, source) => {
      const value = options(source)
      value.inputSchema = {
        type: 'object',
        properties: {
          customer: { type: 'string', title: '客户名称', default: '默认客户' },
          count: { type: 'integer', title: '数量', default: 2 }
        }
      }
      return value
    })
    const wrapper = render()
    await flushPromises()
    const customer = () => dom().get<HTMLInputElement>('input[aria-label="客户名称"]')
    await button(wrapper, 'JSON 输入').trigger('click')
    await dom().get('textarea[aria-label="测试参数 JSON"]').setValue('{"count":2}')
    await button(wrapper, '按字段填写').trigger('click')
    expect(customer().element.value).toBe('')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(customer().element.value).toBe('')
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    expect(customer().element.value).toBe('默认客户')
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'draft')
    await flushPromises()
    expect(customer().element.value).toBe('')
    await dom().get('textarea[aria-label="测试消息"]').setValue('核对缺省参数')
    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({ count: 2 })
  })

  it.each(['字段', 'JSON'])(
    '关闭重开后选项读取失败仍保护%s参数草稿，而不使用加载暂态切换格式',
    async (mode) => {
      mocks.options.mockImplementation(async (_workflow, source) => {
        const value = options(source)
        value.inputSchema = {
          type: 'object',
          properties: { customer: { type: 'string', title: '客户名称', default: '原客户' } }
        }
        return value
      })
      const wrapper = render()
      await flushPromises()
      if (mode === '字段') await dom().get('input[aria-label="客户名称"]').setValue('修改客户')
      else {
        await button(wrapper, 'JSON 输入').trigger('click')
        await dom().get('textarea[aria-label="测试参数 JSON"]').setValue('{"customer":"修改客户"}')
      }
      await wrapper.setProps({ modelValue: false })
      mocks.options.mockRejectedValueOnce(new Error('选项暂时无法读取'))
      await wrapper.setProps({ modelValue: true })
      await flushPromises()
      const unload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unload)
      expect(unload.defaultPrevented).toBe(true)
      const leaving = confirmPageLeave()
      await flushPromises()
      const cancel = dom()
        .findAll('.el-message-box__btns button')
        .find((item) => item.text() === '继续编辑')
      expect(cancel?.exists()).toBe(true)
      await cancel!.trigger('click')
      expect(await leaving).toBe(false)
      await button(wrapper, '重新读取测试选项').trigger('click')
      await flushPromises()
      if (mode === '字段')
        expect(dom().get<HTMLInputElement>('input[aria-label="客户名称"]').element.value).toBe(
          '修改客户'
        )
      else
        expect(
          dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]').element.value
        ).toBe('{"customer":"修改客户"}')
    }
  )

  it('选项重读失败后重试及修订更新只同步程序默认值，不吞掉已有编辑', async () => {
    let defaultMessage = '初始默认消息'
    mocks.options.mockImplementation(async (_workflow, source) => {
      const value = options(source)
      value.inputSchema = {
        type: 'object',
        properties: { user_input: { type: 'string', default: defaultMessage } }
      }
      value.configSchema = [{ key: 'note', type: 'string', label: '说明', default: '原说明' }]
      return value
    })
    const wrapper = render()
    await flushPromises()
    await dom().get('input[aria-label="安装参数 说明"]').setValue('编辑内容')
    await wrapper.setProps({ modelValue: false })
    mocks.options.mockRejectedValueOnce(new Error('暂时无法读取选项'))
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    await button(wrapper, '重新读取测试选项').trigger('click')
    await flushPromises()
    expect(dom().get<HTMLInputElement>('input[aria-label="安装参数 说明"]').element.value).toBe(
      '编辑内容'
    )
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    defaultMessage = '新修订默认消息'
    await wrapper.setProps({ draftRevision: 8 })
    await flushPromises()
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '新修订默认消息'
    )
    await dom().get('input[aria-label="安装参数 说明"]').setValue('原说明')
    await expectCleanLeave()
  })

  it.each([
    { scenario: '移除默认值时清空未编辑消息', removeProperty: false, edits: [], expected: '' },
    { scenario: '移除消息属性时清空未编辑消息', removeProperty: true, edits: [], expected: '' },
    {
      scenario: '移除消息属性时保留显式输入',
      removeProperty: true,
      edits: ['用户填写的消息'],
      expected: '用户填写的消息'
    },
    {
      scenario: '移除默认值时保留与旧默认值相同的显式输入',
      removeProperty: false,
      edits: ['临时消息', '默认测试消息'],
      expected: '默认测试消息'
    },
    { scenario: '移除默认值时保留显式清空', removeProperty: false, edits: [''], expected: '' }
  ])('重新打开下一草稿修订的测试面板时$scenario', async ({ removeProperty, edits, expected }) => {
    mocks.options.mockImplementation(async (_workflow, source: WorkflowTestSource) => {
      const value = options(source)
      if (source.kind === 'draft' && source.draftRevision === 8) {
        const properties = { ...(value.inputSchema.properties as Record<string, unknown>) }
        if (removeProperty) {
          delete properties.user_input
          value.inputSchema.required = ['count']
        } else {
          properties.user_input = { type: 'string' }
        }
        value.inputSchema.properties = properties
      }
      return value
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render()
    await flushPromises()
    const message = () => dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]')
    expect(message().element.value).toBe('默认测试消息')
    for (const edit of edits) await message().setValue(edit)
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ draftRevision: 8, modelValue: true })
    await flushPromises()

    expect(mocks.options.mock.lastCall?.[1]).toEqual({ kind: 'draft', draftRevision: 8 })
    expect.soft(message().element.value).toBe(expected)
    if (!edits.length) await expectCleanLeave()
    await dom().get('form').trigger('submit')
    await flushPromises()
    if (expected) {
      expect(mocks.create).toHaveBeenCalledOnce()
      expect(mocks.create.mock.lastCall?.[0]).toMatchObject({
        source: { kind: 'draft', draftRevision: 8 },
        userInput: expected
      })
    } else {
      expect.soft(mocks.create).not.toHaveBeenCalled()
      expect.soft(mocks.submit).not.toHaveBeenCalled()
      await vi.waitFor(() =>
        expect(dom().get('.el-form-item__error').text()).toBe('请填写测试消息')
      )
    }
  })

  it('同一来源读取选项失败后重试保留已确认的业务默认值和显式覆盖', async () => {
    const wrapper = render()
    await flushPromises()
    const input = (label: string) => dom().get<HTMLInputElement>(`input[aria-label="${label}"]`)
    expect(input('处理数量').element.value).toBe('0')
    await input('客户名称').setValue('选项重试客户')
    await wrapper.setProps({ modelValue: false })
    mocks.options.mockRejectedValueOnce(new Error('选项暂时无法读取'))
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(dom().text()).toContain('选项暂时无法读取')
    expect(mocks.create).not.toHaveBeenCalled()

    await button(wrapper, '重新读取测试选项').trigger('click')
    await flushPromises()
    expect(mocks.options.mock.calls.map(([, source]) => source)).toEqual([
      { kind: 'draft', draftRevision: 7 },
      { kind: 'draft', draftRevision: 7 },
      { kind: 'draft', draftRevision: 7 }
    ])
    expect(input('处理数量').element.value).toBe('0')
    expect(input('客户名称').element.value).toBe('选项重试客户')
    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({
      customer: '选项重试客户',
      count: 0,
      urgent: false
    })
  })

  it('重新打开新草稿修订时更新继承值，保留与旧默认值相同的覆盖及显式空文本', async () => {
    mocks.options.mockImplementation(async (_workflow, source: WorkflowTestSource) => {
      const value = options(source)
      const revised = source.kind === 'draft' && source.draftRevision === 8
      value.configSchema = [
        { key: 'threshold', type: 'number', label: '继承金额', default: revised ? 1000 : 500 },
        { key: 'override', type: 'number', label: '覆盖金额', default: revised ? 900 : 500 },
        { key: 'note', type: 'string', label: '备注', default: revised ? '新备注' : '旧备注' },
        { key: 'flag', type: 'boolean', label: '布尔覆盖', default: true },
        { key: 'cleared', type: 'boolean', label: '清除选择', default: revised },
        {
          key: 'optional',
          type: 'string',
          label: '旧默认',
          ...(revised ? {} : { default: '旧值' })
        }
      ]
      return value
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render()
    await flushPromises()
    const input = (label: string) =>
      dom().get<HTMLInputElement>(`input[aria-label="安装参数 ${label}"]`)
    expect(input('继承金额').element.value).toBe('500')
    await input('覆盖金额').setValue('600')
    await input('覆盖金额').setValue('500')
    await input('备注').setValue('')
    select(wrapper, '安装参数 布尔覆盖').vm.$emit('update:modelValue', false)
    select(wrapper, '安装参数 清除选择').vm.$emit('update:modelValue', undefined)
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'draft')
    await flushPromises()
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ draftRevision: 8, modelValue: true })
    await flushPromises()

    expect(input('继承金额').element.value).toBe('1000')
    expect(input('覆盖金额').element.value).toBe('500')
    expect(input('备注').element.value).toBe('')
    expect(input('旧默认').element.value).toBe('')
    expect(select(wrapper, '安装参数 布尔覆盖').props('modelValue')).toBe(false)
    expect(select(wrapper, '安装参数 清除选择').props('modelValue')).toBeUndefined()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      source: { kind: 'draft', draftRevision: 8 },
      config: { threshold: 1000, override: 500, note: '', flag: false, cleared: true }
    })
    expect(mocks.create.mock.calls[0]![0].config).not.toHaveProperty('optional')
  })

  it('业务参数在重新打开新草稿修订时更新继承值并保留显式覆盖', async () => {
    mocks.options.mockImplementation(async (_workflow, source: WorkflowTestSource) => {
      const value = options(source)
      const revised = source.kind === 'draft' && source.draftRevision === 8
      value.inputSchema = {
        type: 'object',
        properties: {
          threshold: { type: 'integer', title: '继承金额', default: revised ? 1000 : 500 },
          override: { type: 'integer', title: '覆盖金额', default: revised ? 900 : 500 },
          count: { type: 'integer', title: '数量', default: revised ? 3 : 2 },
          flag: { type: 'boolean', title: '是否启用', default: true },
          cleared: { type: 'integer', title: '清空数量', default: revised ? 40 : 20 },
          optional: { type: 'string', title: '旧默认', ...(revised ? {} : { default: '旧值' }) }
        }
      }
      return value
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render()
    await flushPromises()
    const input = (label: string) => dom().get<HTMLInputElement>(`input[aria-label="${label}"]`)
    expect(input('继承金额').element.value).toBe('500')
    expect(input('旧默认').element.value).toBe('旧值')
    await input('覆盖金额').setValue('600')
    await input('覆盖金额').setValue('500')
    await input('数量').setValue('0')
    select(wrapper, '是否启用').vm.$emit('update:modelValue', false)
    await input('清空数量').setValue('')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ draftRevision: 8, modelValue: true })
    await flushPromises()

    expect(input('继承金额').element.value).toBe('1000')
    expect(input('覆盖金额').element.value).toBe('500')
    expect(input('数量').element.value).toBe('0')
    expect(select(wrapper, '是否启用').props('modelValue')).toBe(false)
    expect(input('清空数量').element.value).toBe('')
    expect(input('旧默认').element.value).toBe('')
    await dom().get('textarea[aria-label="测试消息"]').setValue('核对业务参数')
    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    const [{ source, parameters }] = mocks.create.mock.calls[0]!
    expect(source).toEqual({ kind: 'draft', draftRevision: 8 })
    expect(parameters).toEqual({ threshold: 1000, override: 500, count: 0, flag: false })
  })

  it.each([
    { mode: '未编辑时刷新预览', edited: false },
    { mode: '已编辑时保留原文和缺省字段', edited: true }
  ])('业务参数 JSON 在草稿修订更新后$mode', async ({ edited }) => {
    mocks.options.mockImplementation(async (_workflow, source: WorkflowTestSource) => {
      const value = options(source)
      const revised = source.kind === 'draft' && source.draftRevision === 8
      value.inputSchema = {
        type: 'object',
        properties: {
          threshold: { type: 'integer', default: revised ? 1000 : 500 },
          optional: { type: 'string', default: revised ? '新默认' : '旧默认' }
        }
      }
      return value
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    const json = () => dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]')
    expect(JSON.parse(json().element.value)).toEqual({ threshold: 500, optional: '旧默认' })
    const editedJson = '{ "threshold" : 0 }'
    if (edited) await json().setValue(editedJson)
    await wrapper.setProps({ draftRevision: 8 })
    await flushPromises()

    const expected = edited ? { threshold: 0 } : { threshold: 1000, optional: '新默认' }
    if (edited) expect(json().element.value).toBe(editedJson)
    expect(JSON.parse(json().element.value)).toEqual(expected)
    await dom().get('textarea[aria-label="测试消息"]').setValue('核对业务参数 JSON')
    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    const [{ source, parameters }] = mocks.create.mock.calls[0]!
    expect(source).toEqual({ kind: 'draft', draftRevision: 8 })
    expect(parameters).toEqual(expected)
  })

  it.each([false, true])(
    '明确创建回执仅清理已提交来源，其他来源草稿保留=%s',
    async (otherDraft) => {
      const wrapper = render()
      await flushPromises()
      if (otherDraft) await dom().get('textarea[aria-label="测试消息"]').setValue('其他来源草稿')
      select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
      await flushPromises()
      await dom().get('textarea[aria-label="测试消息"]').setValue('已提交消息')
      mocks.create.mockResolvedValue(
        receipt({ source: options({ kind: 'publication', definitionVersionId: 'pub:1' }).source })
      )
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create).toHaveBeenCalledOnce()
      const unload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unload)
      expect(unload.defaultPrevented).toBe(otherDraft)
      if (!otherDraft) await expectCleanLeave()
    }
  )

  it('创建UNKNOWN及查询未找到不清草稿，原请求回执确认后才清理', async () => {
    render()
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('原请求消息')
    mocks.create.mockRejectedValueOnce(new HttpClientError({ status: 408, userMessage: '超时' }))
    mocks.byRequest.mockRejectedValueOnce(
      new HttpClientError({ status: 404, userMessage: '未找到' })
    )
    await dom().get('form').trigger('submit')
    await flushPromises()
    const unknown = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unknown)
    expect(unknown.defaultPrevented).toBe(true)
    await dom()
      .findAll('button')
      .find((item) => item.text() === '查询测试状态')!
      .trigger('click')
    await flushPromises()
    const notFound = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(notFound)
    expect(notFound.defaultPrevented).toBe(true)
    await dom()
      .findAll('button')
      .find((item) => item.text() === '查询测试状态')!
      .trigger('click')
    await flushPromises()
    await expectCleanLeave()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it.each(['string', 'textarea'])(
    '测试安装保留主动清空的可选%s，而未修改字段保留默认值',
    async (type) => {
      mocks.options.mockResolvedValue({
        ...options(),
        configSchema: [
          { key: 'cleared', type, label: '清空内容', default: '原默认内容' },
          { key: 'untouched', type, label: '保留内容', default: '保留默认内容' }
        ]
      })
      render()
      await flushPromises()
      const input = dom().get('[aria-label="安装参数 清空内容"]')
      expect((input.element as HTMLInputElement).value).toBe('原默认内容')
      await input.setValue('')
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create).toHaveBeenCalledOnce()
      expect(mocks.create.mock.calls[0]![0].config).toEqual({
        cleared: '',
        untouched: '保留默认内容'
      })
    }
  )

  it.each(['', '   '])('测试安装的必填文本清空或空白时阻断创建：%j', async (value) => {
    mocks.options.mockResolvedValue({
      ...options(),
      configSchema: [
        {
          key: 'required',
          type: 'string',
          label: '必填内容',
          required: true,
          default: '原默认内容'
        }
      ]
    })
    render()
    await flushPromises()
    await dom().get('[aria-label="安装参数 必填内容"]').setValue(value)
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('源Schema的测试消息只出现一次，默认0/false和冻结参数进入创建，正式chat只发送回执身份与正文', async () => {
    render()
    await flushPromises()
    expect(dom().findAll('textarea[aria-label="测试消息"]')).toHaveLength(1)
    expect(dom().find('input[aria-label="消息来源"]').exists()).toBe(false)
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '默认测试消息'
    )
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      requestId: 'request-fixed',
      source: { kind: 'draft', draftRevision: 7 },
      userInput: '默认测试消息',
      parameters: { customer: '测试客户', count: 0, urgent: false },
      config: { enabled: false },
      budget: recommended
    })
    expect(mocks.create.mock.calls[0]![0].parameters).not.toHaveProperty('user_input')
    expect(mocks.submit).toHaveBeenCalledExactlyOnceWith({
      session_id: 'session:1',
      agent_id: 'agent:1',
      content: [{ type: 'text', text: '后端冻结原文🙂' }],
      client_message_id: 'initial:1',
      context: { end_user_id: 'user:1' },
      references: []
    })
    expect(mocks.trace.mock.calls.at(-1)![0]).toEqual({
      session_id: 'session:1',
      root_input_id: 'initial:1'
    })
    expect(dom().text()).toContain('未知')
    expect(dom().text()).toContain('金额未提供')
    expect(dom().text()).toContain('费用尚未确认')
    const link = dom().get('.test-trace-link')
    expect(link.text()).toBe('查看完整执行追踪与用量（新标签页）')
    expect(link.attributes('href')).toBe('/admin/chat/sessions/session%3A1/trace')
    expect(link.attributes('data-root')).toBe('initial:1')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    expect(
      dom()
        .findAll('.el-descriptions__cell')
        .some((cell) => cell.text() === '用量未知调用')
    ).toBe(true)
  })
  it('真实费用精确显示分转元的负调整及亚分，大整数与部分未确认不被截断', async () => {
    mocks.trace.mockResolvedValue({
      summary: { session_id: 'session:1' },
      usage_summary: {
        calls: 2,
        tokens: null,
        prompt_tokens: null,
        completion_tokens: null,
        amount_by_currency: { CNY: '-9007199254740993123456789.125' },
        unknown_usage_calls: 1,
        cost_coverage: {
          status: 'PARTIAL',
          total_events: 2,
          priced_events: 0,
          unconfirmed_events: 2,
          missing_model_attempts: 1
        }
      },
      diagnostics: {}
    })
    render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(dom().text()).toContain('CNY -90,071,992,547,409,931,234,567.89125')
    expect(dom().text()).toContain('部分费用未确认')
    expect(dom().text()).toContain('2 条费用待确认')
    expect(dom().text()).toContain('1 次模型调用缺少费用记录')
    expect(dom().text()).toContain('用量未知调用')
    expect(dom().text()).toContain('未知')
  })

  it.each([
    { coverage: 'NO_CALLS', calls: 0, tokens: null, unknown: 0, display: '无模型调用' },
    { coverage: 'UNKNOWN', calls: 1, tokens: null, unknown: 1, display: '未知' },
    { coverage: 'COMPLETE', calls: 1, tokens: '0', unknown: 0, display: '0' }
  ])(
    'Token 展示区分 $coverage 与有效计量',
    async ({ coverage, calls, tokens, unknown, display }) => {
      mocks.trace.mockResolvedValue({
        summary: { session_id: 'session:1', coverage: { status: coverage } },
        usage_summary: { calls, tokens, unknown_usage_calls: unknown, amount_by_currency: {} }
      })
      render()
      await flushPromises()
      await dom().get('form').trigger('submit')
      await flushPromises()
      const usage = dom().findAll('.el-descriptions__cell')
      const label = usage.findIndex((cell) => cell.text() === 'Token')
      expect(label).toBeGreaterThanOrEqual(0)
      expect(usage[label + 1]!.text()).toBe(display)
    }
  )

  it.each([
    {
      amount: { CNY: '0' },
      status: 'COMPLETE',
      events: 1,
      priced: 1,
      missing: 0,
      text: 'CNY 0.00',
      notice: '全部费用已确认'
    },
    {
      amount: {},
      status: 'NO_COSTS',
      events: 0,
      priced: 0,
      missing: 0,
      text: '金额未提供',
      notice: '暂无费用记录'
    },
    {
      amount: {},
      status: 'UNKNOWN',
      events: 0,
      priced: 0,
      missing: 1,
      text: '金额未提供',
      notice: '费用尚未确认'
    }
  ])(
    '费用状态$status保留已知零与没有金额的区别',
    async ({ amount, status, events, priced, missing, text, notice }) => {
      mocks.trace.mockResolvedValue({
        summary: { session_id: 'session:1' },
        usage_summary: {
          calls: 1,
          tokens: null,
          prompt_tokens: null,
          completion_tokens: null,
          amount_by_currency: amount,
          unknown_usage_calls: 0,
          cost_coverage: {
            status,
            total_events: events,
            priced_events: priced,
            unconfirmed_events: 0,
            missing_model_attempts: missing
          }
        }
      })
      render()
      await flushPromises()
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(dom().text()).toContain(text)
      expect(dom().text()).toContain(notice)
      if (!Object.keys(amount).length) expect(dom().text()).not.toContain('CNY 0.00')
    }
  )
  it('新建工作流可在测试面板内保存草稿并加载该修订的测试选项', async () => {
    const wrapper = render({ draftRevision: undefined, dirty: true })
    await flushPromises()
    expect(dom().text()).toContain('请先保存工作流草稿，再配置测试')
    expect(mocks.options).not.toHaveBeenCalled()
    permissions.value = ['foundation.workflows.update']
    await flushPromises()
    expect(
      dom()
        .findAll('button')
        .some((value) => value.text() === '先保存草稿')
    ).toBe(false)
    permissions.value = ['foundation.workflows.create', 'foundation.workflows.update']
    await flushPromises()
    await button(wrapper, '先保存草稿').trigger('click')
    expect(wrapper.emitted('save')).toHaveLength(1)
    await wrapper.setProps({ draftRevision: 7, dirty: false })
    await flushPromises()
    expect(mocks.options.mock.calls.at(-1)![1]).toEqual({ kind: 'draft', draftRevision: 7 })
    expect(button(wrapper, '创建并测试').props('disabled')).toBe(false)
  })
  it('草稿dirty先保存但不丢消息和参数；显式发布版本不被本地dirty锁住', async () => {
    const wrapper = render({ dirty: true })
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('未保存测试输入')
    expect(button(wrapper, '创建并测试').props('disabled')).toBe(true)
    await button(wrapper, '先保存草稿').trigger('click')
    expect(wrapper.emitted('save')).toHaveLength(1)
    await wrapper.setProps({ draftRevision: 8, dirty: false })
    await flushPromises()
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '未保存测试输入'
    )
    expect(mocks.options.mock.calls.at(-1)![1]).toEqual({ kind: 'draft', draftRevision: 8 })
    await wrapper.setProps({ dirty: true })
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    expect(button(wrapper, '创建并测试').props('disabled')).toBe(false)
    expect(dom().text()).toContain('不包含未保存的草稿修改')
  })
  it('一次保存并测试使用新修订，保留消息并只提交一次', async () => {
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('确定的测试消息')
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(saveDraft).toHaveBeenCalledOnce()
    expect(
      mocks.options.mock.calls.filter(([, source]) => source.draftRevision === 8)
    ).toHaveLength(1)
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      source: { kind: 'draft', draftRevision: 8 },
      userInput: '确定的测试消息'
    })
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('保存并测试遇到新安装默认值时展示新值并等待再次启动', async () => {
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.options.mockImplementation(async (_workflow, source: WorkflowTestSource) => {
      const value = options(source)
      value.configSchema = [
        {
          key: 'threshold',
          type: 'number',
          label: '复核金额',
          default: source.kind === 'draft' && source.draftRevision === 8 ? 1000 : 500
        }
      ]
      return value
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(saveDraft).toHaveBeenCalledOnce()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(dom().text()).toContain('保存后的测试选项已变化')
    expect(dom().get<HTMLInputElement>('input[aria-label="安装参数 复核金额"]').element.value).toBe(
      '1000'
    )

    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0].config).toEqual({ threshold: 1000 })
  })
  it('保存并测试遇到新业务默认值时展示新值并等待再次启动', async () => {
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.options.mockImplementation(async (_workflow, source: WorkflowTestSource) => {
      const value = options(source)
      value.inputSchema = {
        type: 'object',
        properties: {
          user_input: { type: 'string', default: '默认测试消息' },
          threshold: {
            type: 'integer',
            title: '业务复核金额',
            default: source.kind === 'draft' && source.draftRevision === 8 ? 1000 : 500
          }
        }
      }
      return value
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    const threshold = () => dom().get<HTMLInputElement>('input[aria-label="业务复核金额"]')
    expect(threshold().element.value).toBe('500')
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(saveDraft).toHaveBeenCalledOnce()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(dom().text()).toContain('保存后的测试选项已变化')
    expect(threshold().element.value).toBe('1000')

    await button(wrapper, '创建并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    const [{ source, parameters }] = mocks.create.mock.calls[0]!
    expect(source).toEqual({ kind: 'draft', draftRevision: 8 })
    expect(parameters).toEqual({ threshold: 1000 })
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('读取选项发现源草稿过时后引导读取最新草稿，不重复请求旧修订', async () => {
    mocks.options.mockRejectedValueOnce(
      new HttpClientError({
        status: 409,
        code: 'workflow_test_source_conflict',
        userMessage: '当前状态不允许此操作'
      })
    )
    const wrapper = render()
    await flushPromises()
    expect(dom().text()).toContain('源草稿已更新，请读取最新草稿后再测试。测试消息与参数会保留。')
    expect(dom().text()).not.toContain('重新读取测试选项')
    await button(wrapper, '读取最新草稿').trigger('click')
    expect(wrapper.emitted('refresh-draft')).toHaveLength(1)
    expect(mocks.options).toHaveBeenCalledOnce()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('创建时源草稿过时后保留测试输入，读取新修订不会自动创建或发送', async () => {
    mocks.create.mockRejectedValueOnce(
      new HttpClientError({
        status: 409,
        code: 'workflow_test_source_conflict',
        userMessage: '当前状态不允许此操作'
      })
    )
    const wrapper = render()
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('保留此测试任务')
    await dom().get('input[aria-label="客户名称"]').setValue('保留此参数')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toBeNull()
    expect(dom().text()).not.toContain('创建并测试')
    await button(wrapper, '读取最新草稿').trigger('click')
    expect(wrapper.emitted('refresh-draft')).toHaveLength(1)
    await wrapper.setProps({ draftRevision: 8 })
    await flushPromises()
    expect(mocks.options.mock.calls.at(-1)![1]).toEqual({ kind: 'draft', draftRevision: 8 })
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '保留此测试任务'
    )
    expect(dom().get<HTMLInputElement>('input[aria-label="客户名称"]').element.value).toBe(
      '保留此参数'
    )
    expect(dom().text()).not.toContain('读取最新草稿')
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.submit).not.toHaveBeenCalled()
    mocks.create.mockResolvedValueOnce(
      receipt({ source: options({ kind: 'draft', draftRevision: 8 }).source })
    )
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(mocks.create.mock.calls[1]![0]).toMatchObject({
      source: { kind: 'draft', draftRevision: 8 },
      userInput: '保留此测试任务',
      parameters: { customer: '保留此参数' }
    })
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('保存后测试选项变化时保留消息并要求重新核对', async () => {
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.options.mockImplementation(async (_workflow, source) => ({
      ...options(source),
      costNotice: source.draftRevision === 8 ? '费用已变化' : '原费用'
    }))
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('保留原消息')
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(dom().text()).toContain('测试选项已变化')
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '保留原消息'
    )
  })
  it('保存后选项读取失败时不创建测试，保留测试消息', async () => {
    let failRead = true
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.options.mockImplementation(async (_workflow, source) => {
      if (failRead && source.kind === 'draft' && source.draftRevision === 8) {
        failRead = false
        throw Error('选项读取失败')
      }
      return options(source)
    })
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('保留原消息')
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(
      mocks.options.mock.calls.filter(([, source]) => source.draftRevision === 8)
    ).toHaveLength(1)
    expect(dom().text()).toContain('选项读取失败')
    expect(mocks.submit).not.toHaveBeenCalled()
    await button(wrapper, '重新读取测试选项').trigger('click')
    await flushPromises()
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '保留原消息'
    )
  })
  it('保存后等待同一修订的选项读取完成才启动测试', async () => {
    let finish!: (value: WorkflowTestOptions) => void
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.options.mockImplementation(async (_workflow, source) =>
      source.kind === 'draft' && source.draftRevision === 8
        ? new Promise<WorkflowTestOptions>((resolve) => {
            finish = resolve
          })
        : options(source)
    )
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(
      mocks.options.mock.calls.filter(([, source]) => source.draftRevision === 8)
    ).toHaveLength(1)
    expect(mocks.create).not.toHaveBeenCalled()
    finish(options({ kind: 'draft', draftRevision: 8 }))
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('保存返回相同修订时仍重新读取测试选项', async () => {
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ dirty: false })
      return 7
    })
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    const before = mocks.options.mock.calls.length
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(mocks.options).toHaveBeenCalledTimes(before + 1)
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('保存后的选项读取期间切换身份，迟到响应不启动旧测试或覆盖新身份', async () => {
    let finish!: (value: WorkflowTestOptions) => void
    let pending = true
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.options.mockImplementation(async (_workflow, source) => {
      if (source.kind === 'draft' && source.draftRevision === 8 && pending) {
        pending = false
        return new Promise<WorkflowTestOptions>((resolve) => {
          finish = resolve
        })
      }
      return { ...options(source), costNotice: '新身份选项' }
    })
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    localStorage.setItem('test.auth.session', 'other')
    await wrapper.setProps({ identityVersion: 2 })
    await flushPromises()
    finish({ ...options({ kind: 'draft', draftRevision: 8 }), costNotice: '旧身份迟到选项' })
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(dom().text()).toContain('新身份选项')
    expect(dom().text()).not.toContain('旧身份迟到选项')
  })
  it('保存期间身份变化不继续原测试意图', async () => {
    let complete!: (revision: number) => void
    const saveDraft = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          complete = resolve
        })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '保存并测试').trigger('click')
    localStorage.setItem('test.auth.session', 'other')
    await wrapper.setProps({ identityVersion: 2, draftRevision: 8, dirty: false })
    complete(8)
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('保存未确认时不创建测试并说明后续处理', async () => {
    const wrapper = render({
      dirty: true,
      saveDraft: vi.fn().mockResolvedValue(undefined),
      identityVersion: 1
    })
    await flushPromises()
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(dom().text()).toContain('草稿保存尚未确认')
  })
  it('保存过程中关闭并重新打开面板，不继续先前测试意图', async () => {
    let complete!: (revision: number) => void
    const saveDraft = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          complete = resolve
        })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '保存并测试').trigger('click')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true, draftRevision: 8, dirty: false })
    complete(8)
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it('测试创建返回前切换身份时保留原请求且不派发消息', async () => {
    let complete!: (value: WorkflowTestReceipt) => void
    mocks.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve
        })
    )
    const wrapper = render({ identityVersion: 1 })
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    localStorage.setItem('test.auth.session', 'other')
    await wrapper.setProps({ identityVersion: 2 })
    complete(receipt())
    await flushPromises()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('request-fixed')
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['other', 'flow']))
    ).toBeNull()
  })
  it.each([400, 401, 403])('创建收到普通 %i 时保留原请求并禁止重复创建', async (status) => {
    mocks.create.mockRejectedValueOnce(new HttpClientError({ status, userMessage: '未确认' }))
    render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('request-fixed')
    expect(dom().text()).toContain('查询原测试')
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('创建收到明确业务拒绝码时允许修正后重新提交', async () => {
    mocks.create.mockRejectedValueOnce(
      new HttpClientError({
        status: 400,
        code: 'workflow_test_budget_invalid',
        userMessage: '预算无效'
      })
    )
    render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toBeNull()
    expect(dom().text()).toContain('预算无效')
  })
  it('明确拒绝但无法清除原请求时保留记录并阻止重发', async () => {
    mocks.create.mockRejectedValueOnce(
      new HttpClientError({
        status: 400,
        code: 'workflow_test_budget_invalid',
        userMessage: '预算无效'
      })
    )
    render()
    await flushPromises()
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw Error('storage unavailable')
    })
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('request-fixed')
    expect(dom().text()).toContain('测试创建已明确拒绝，但无法清除本地记录')
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(dom().find('form').exists()).toBe(false)
  })
  it('初始消息发送期间切换工作流不将回执写入新工作流', async () => {
    let complete!: (value: unknown) => void
    mocks.submit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve
        })
    )
    const wrapper = render({ identityVersion: 1 })
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.submit).toHaveBeenCalledOnce()
    await wrapper.setProps({ workflowId: 'other' })
    const reads = mocks.get.mock.calls.length
    complete({ session_id: 'session:1', status: 'accepted' })
    await flushPromises()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('sending')
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'other']))
    ).toBeNull()
    expect(mocks.get).toHaveBeenCalledTimes(reads)
  })
  it('登录状态存储无法读取时不派发测试创建', async () => {
    render()
    await flushPromises()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => {
      if (key === 'test.auth.session') throw Error('storage unavailable')
      return null
    })
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(dom().text()).toContain('无法读取登录状态')
  })
  it('无法保存原测试请求时不创建资源也不发送消息', async () => {
    render()
    await flushPromises()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('storage unavailable')
    })
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(dom().text()).toContain('无法保存原测试请求，未发送')
  })
  it('无法保存初始发送记录时不派发消息且保留原测试', async () => {
    const key = 'noewise:workflow-test:' + JSON.stringify(['actor', 'flow'])
    sessionStorage.setItem(
      key,
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'not_sent',
        closing: false
      })
    )
    mocks.get.mockResolvedValue(receipt())
    const wrapper = render({ identityVersion: 1 })
    await flushPromises()
    const original = sessionStorage.getItem(key)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('storage unavailable')
    })
    await button(wrapper, '开始已创建的测试').trigger('click')
    await flushPromises()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(key)).toBe(original)
    expect(button(wrapper, '开始已创建的测试').props('loading')).toBe(false)
    expect(dom().text()).toContain('无法保存初始输入记录')
  })
  it('仅在 JSON 中填写测试消息也可保存并测试', async () => {
    const saveDraft = vi.fn(async () => {
      await wrapper.setProps({ draftRevision: 8, dirty: false })
      return 8
    })
    mocks.create.mockImplementation(async (input) =>
      receipt({ source: options(input.source).source })
    )
    const wrapper = render({ dirty: true, saveDraft, identityVersion: 1 })
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    await dom()
      .get('textarea[aria-label="测试参数 JSON"]')
      .setValue('{"user_input":"JSON 消息","count":0,"urgent":false}')
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0].userInput).toBe('JSON 消息')
  })
  it('JSON消息与上方冲突时阻止创建，统一后只提交一个测试消息', async () => {
    const wrapper = render()
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('上方消息')
    await button(wrapper, 'JSON 输入').trigger('click')
    await dom()
      .get('textarea[aria-label="测试参数 JSON"]')
      .setValue(JSON.stringify({ user_input: '不同消息', count: 0, urgent: false }))
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(dom().text()).toContain('JSON 中的测试消息与上方内容不同'))
    expect(dom().get('.el-form-item__error').text()).toContain('JSON 中的测试消息与上方内容不同')
    expect(document.activeElement).toBe(dom().get('textarea[aria-label="测试参数 JSON"]').element)
    await dom()
      .get('textarea[aria-label="测试参数 JSON"]')
      .setValue(JSON.stringify({ user_input: '上方消息', count: 0, urgent: false }))
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      userInput: '上方消息',
      parameters: { count: 0, urgent: false }
    })
    expect(mocks.create.mock.calls[0]![0].parameters).not.toHaveProperty('user_input')
  })
  it.each(['JSON', '字段'])(
    '服务端参数拒绝在%s输入处保留诊断与草稿，纠正后才提交新测试',
    async (mode) => {
      vi.mocked(crypto.randomUUID).mockReturnValueOnce(
        'request-rejected' as ReturnType<typeof crypto.randomUUID>
      )
      const wrapper = render()
      await flushPromises()
      if (mode === 'JSON') {
        await button(wrapper, 'JSON 输入').trigger('click')
        await dom()
          .get('textarea[aria-label="测试参数 JSON"]')
          .setValue('{"count":"private-value","urgent":false}')
      }
      const diagnostic = '测试参数路径 /count：类型不符合定义，请核对数字、文本、布尔值或对象类型'
      mocks.create.mockRejectedValueOnce(
        new HttpClientError({
          status: 422,
          code: 'workflow_test_input_invalid',
          userMessage: '提交内容未通过校验',
          fieldErrors: { parameters: diagnostic }
        })
      )
      await dom().get('form').trigger('submit')
      await flushPromises()
      await vi.waitFor(() => expect(dom().get('[role="alert"]').text()).toBe(diagnostic))
      expect(dom().find('.el-message').exists()).toBe(false)
      expect(mocks.submit).not.toHaveBeenCalled()
      expect(mocks.byRequest).not.toHaveBeenCalled()
      expect(dom().text()).not.toContain('创建结果尚未确认')
      const originalRequest = mocks.create.mock.calls[0]![0].requestId
      if (mode === 'JSON') {
        const json = dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]')
        expect(json.element.value).toContain('private-value')
        expect(document.activeElement).toBe(json.element)
        await json.setValue('{"count":0,"urgent":false}')
      } else {
        await dom().get('input[aria-label="客户名称"]').setValue('纠正后的客户')
      }
      await vi.waitFor(() => expect(dom().find('[role="alert"]').exists()).toBe(false))
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create).toHaveBeenCalledTimes(2)
      expect(mocks.create.mock.calls[1]![0].requestId).not.toBe(originalRequest)
      expect(mocks.submit).toHaveBeenCalledOnce()
    }
  )
  it('JSON 中必填参数为 null 时不创建测试，修正为零后可继续', async () => {
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    await dom()
      .get('textarea[aria-label="测试参数 JSON"]')
      .setValue('{"count":null,"urgent":false}')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(dom().text()).toContain('请填写测试参数：处理数量'))
    expect(dom().get('.el-form-item__error').text()).toBe('请填写测试参数：处理数量')
    expect(dom().find('.el-message').exists()).toBe(false)
    await dom().get('textarea[aria-label="测试参数 JSON"]').setValue('{"count":0,"urgent":false}')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({ count: 0, urgent: false })
  })
  it('JSON 中必传文本可以显式为空，并按原值创建测试', async () => {
    const value = options()
    value.inputSchema.required = ['user_input', 'customer', 'count']
    mocks.options.mockResolvedValue(value)
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    await dom()
      .get('textarea[aria-label="测试参数 JSON"]')
      .setValue('{"customer":"","count":0,"urgent":false}')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({
      customer: '',
      count: 0,
      urgent: false
    })
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('测试消息与必填参数的错误定位到字段，编辑后清除且修正前不创建或发送', async () => {
    const value = options()
    value.inputSchema.required = ['user_input', 'customer', 'count']
    mocks.options.mockResolvedValue(value)
    render()
    await flushPromises()
    const message = dom().get('textarea[aria-label="测试消息"]')
    const customer = dom().get('input[aria-label="客户名称"]')
    await message.setValue('')
    await customer.setValue('')
    await dom().get('form').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => expect(dom().get('.el-form-item__error').text()).toBe('请填写测试消息'))
    expect(document.activeElement).toBe(message.element)
    expect(dom().find('.el-message').exists()).toBe(false)
    await message.setValue('验证输入')
    await vi.waitFor(() => expect(dom().find('.el-form-item__error').exists()).toBe(false))
    await dom().get('form').trigger('submit')
    await flushPromises()
    await vi.waitFor(() =>
      expect(dom().get('.el-form-item__error').text()).toBe('请填写测试参数：客户名称')
    )
    expect(document.activeElement).toBe(customer.element)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    await customer.setValue('新客户')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      userInput: '验证输入',
      parameters: { customer: '新客户', count: 0, urgent: false }
    })
  })
  it('保存并测试遇到输入错误时先定位字段，不保存草稿；切换来源清除旧错误', async () => {
    const saveDraft = vi.fn()
    const wrapper = render({ dirty: true, saveDraft })
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('')
    await button(wrapper, '保存并测试').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(dom().get('.el-form-item__error').text()).toBe('请填写测试消息'))
    expect(saveDraft).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    expect(dom().find('.el-form-item__error').exists()).toBe(false)
  })
  it.each([
    ['额外字段', '{"count":0,"extra":"保留"}', 'extra'],
    ['类型不匹配', '{"count":"0"}', '处理数量'],
    ['整数小数', '{"count":1.5}', '处理数量']
  ])('JSON 包含%s时保留原输入，不切换到无法完整显示的表单', async (_case, input, field) => {
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    await dom().get('textarea[aria-label="测试参数 JSON"]').setValue(input)
    await button(wrapper, '按字段填写').trigger('click')
    await flushPromises()
    expect(
      dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]').element.value
    ).toBe(input)
    await vi.waitFor(() => expect(dom().text()).toContain(`参数“${field}”无法在表单中表示`))
    expect(mocks.create).not.toHaveBeenCalled()
    await dom().get('textarea[aria-label="测试参数 JSON"]').setValue('{"count":0,"urgent":false}')
    await button(wrapper, '按字段填写').trigger('click')
    await flushPromises()
    expect(dom().find('textarea[aria-label="测试参数 JSON"]').exists()).toBe(false)
    expect(dom().get<HTMLInputElement>('input[aria-label="处理数量"]').element.value).toBe('0')
    expect(dom().text()).not.toContain('无法在表单中表示')
  })

  it.each(['999.9999999999999999', '1e-400'])(
    'JSON 数值 %s 无法原样提交时保留草稿，修正前不创建测试或切回表单',
    async (literal) => {
      const value = options()
      value.inputSchema.properties = { amount: { type: 'number', title: '订单金额' } }
      value.inputSchema.required = ['amount']
      mocks.options.mockResolvedValue(value)
      const wrapper = render()
      await flushPromises()
      await dom().get('textarea[aria-label="测试消息"]').setValue('核对订单金额')
      await button(wrapper, 'JSON 输入').trigger('click')
      const input = dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]')
      const original = `{"amount":${literal}}`
      await input.setValue(original)
      await button(wrapper, '按字段填写').trigger('click')
      await flushPromises()
      expect(dom().find('textarea[aria-label="测试参数 JSON"]').exists()).toBe(true)
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(input.element.value).toBe(original)
      await vi.waitFor(() => expect(dom().text()).toContain('测试参数包含无法精确提交的数值'))
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.submit).not.toHaveBeenCalled()
      await input.setValue('{"amount":9.99990e2}')
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create.mock.calls[0]![0].parameters).toEqual({ amount: 999.99 })
    }
  )

  it.each(['999.9999999999999999', '1e-400'])(
    '数字表单保留无法精确提交的原文 %s，并阻止测试和切换 JSON',
    async (literal) => {
      const value = options()
      value.inputSchema.properties = { amount: { type: 'number', title: '订单金额' } }
      value.inputSchema.required = ['amount']
      mocks.options.mockResolvedValue(value)
      const wrapper = render()
      await flushPromises()
      await dom().get('textarea[aria-label="测试消息"]').setValue('核对订单金额')
      const input = dom().get<HTMLInputElement>('input[aria-label="订单金额"]')
      await input.setValue(literal)
      await input.trigger('blur')
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.submit).not.toHaveBeenCalled()
      await button(wrapper, 'JSON 输入').trigger('click')
      await vi.waitFor(() =>
        expect(dom().text()).toContain('订单金额无法精确提交，请检查数值精度和范围')
      )
      expect(input.element.value).toBe(literal)
      expect(dom().find('textarea[aria-label="测试参数 JSON"]').exists()).toBe(false)
      await input.setValue('9.99990e2')
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create.mock.calls[0]![0].parameters).toEqual({ amount: 999.99 })
    }
  )

  it.each([
    '{"count":0,"count":100}',
    String.raw`{"count":0,"details":[{"amount":999.99,"\u0061mount":1000}]}`
  ])('JSON 测试输入拒绝同一对象中的重复键并保留原文：%s', async (original) => {
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    const input = dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]')
    await input.setValue(original)
    await dom().get('form').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => expect(dom().text()).toContain('同一 JSON 对象中存在重复参数名'))
    expect(input.element.value).toBe(original)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    await input.setValue('{"count":0,"details":[{"amount":999.99},{"amount":1000}]}')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({
      count: 0,
      details: [{ amount: 999.99 }, { amount: 1000 }]
    })
  })

  it('数值超出范围时指出字段并保留输入，修正后才创建测试', async () => {
    const wrapper = render()
    await flushPromises()
    await button(wrapper, 'JSON 输入').trigger('click')
    const input = dom().get<HTMLTextAreaElement>('textarea[aria-label="测试参数 JSON"]')
    for (const [value, warning] of [
      [-1, '处理数量不能小于 0'],
      [101, '处理数量不能大于 100']
    ] as const) {
      await input.setValue(JSON.stringify({ count: value, urgent: false }))
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(mocks.create).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(dom().text()).toContain(warning))
      expect(input.element.value).toContain(String(value))
    }
    await input.setValue('{"count":100,"urgent":false}')
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create.mock.calls[0]![0].parameters).toEqual({ count: 100, urgent: false })
  })
  it('选项目标身份与请求不一致时不开放创建', async () => {
    mocks.options.mockResolvedValue(options({ kind: 'draft', draftRevision: 8 }))
    render()
    await flushPromises()
    expect(dom().text()).toContain('测试选项与所选版本不一致')
    expect(dom().find('textarea[aria-label="测试消息"]').exists()).toBe(false)
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it('创建在途显示等待，响应失败后保留UNKNOWN且查询在途不要求再次查询', async () => {
    let rejectCreate!: (reason: Error) => void
    let rejectRead!: (reason: Error) => void
    mocks.create.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectCreate = reject
        })
    )
    const wrapper = render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(dom().text()).toContain('正在准备测试')
    expect(dom().text()).not.toContain('结果尚未确认')
    expect(button(wrapper, '查询测试状态').props('disabled')).toBe(true)
    expect(mocks.submit).not.toHaveBeenCalled()
    rejectCreate(new Error('创建响应断开'))
    await flushPromises()
    expect(dom().text()).toContain('结果尚未确认')
    mocks.byRequest.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRead = reject
        })
    )
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(dom().text()).toContain('正在查询测试状态')
    expect(dom().text()).not.toContain('结果尚未确认')
    expect(dom().text()).not.toContain('创建响应断开')
    rejectRead(new Error('查询响应断开'))
    await flushPromises()
    expect(dom().text()).toContain('结果尚未确认')
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.byRequest).toHaveBeenCalledOnce()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('创建UNKNOWN关闭重开只查询原请求，回执确认前不重新POST或发chat', async () => {
    const failure = new HttpClientError({ status: 503, userMessage: '服务暂不可用，请查询状态' })
    mocks.create.mockRejectedValueOnce(failure)
    const wrapper = render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(failure.hasFeedbackOwner).toBe(true)
    expect(dom().findAll('.el-alert--warning')).toHaveLength(1)
    expect(dom().findAll('.el-alert--error')).toHaveLength(0)
    expect(mocks.submit).not.toHaveBeenCalled()
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(mocks.byRequest.mock.calls.at(-1)![0]).toBe('request-fixed')
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(dom().text()).toContain('尚未提交初始输入')
    expect(mocks.trace).not.toHaveBeenCalled()
    expect(dom().find('.test-trace-link').exists()).toBe(false)
    await button(wrapper, '开始已创建的测试').trigger('click')
    await flushPromises()
    expect(mocks.submit).toHaveBeenCalledOnce()
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
  it('初始chat UNKNOWN仅按原资源查询，仍无run回执时不重发，关闭状态必须读回确认', async () => {
    mocks.submit.mockRejectedValueOnce(new TypeError('network disconnected'))
    mocks.get.mockResolvedValue(receipt())
    const wrapper = render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(dom().text()).toContain('结果尚未确认')
    expect(
      wrapper.findAllComponents(ElButton).some((item) => item.text() === '开始已创建的测试')
    ).toBe(false)
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(mocks.submit).toHaveBeenCalledOnce()
    mocks.get.mockResolvedValue(receipt({ status: 'cancelling', closeStatus: 'cancelling' }))
    await button(wrapper, '取消并关闭测试').trigger('click')
    await flushPromises()
    expect(mocks.close.mock.calls[0]![0]).toBe('test:1')
    expect(dom().text()).toContain('正在确认运行是否结束')
    expect(wrapper.findAllComponents(ElButton).some((item) => item.text() === '开始新测试')).toBe(
      false
    )
    mocks.get.mockResolvedValue(receipt({ status: 'closed', closeStatus: 'closed' }))
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
  })
  it('关闭响应未知后保留原请求，查询 open 不能再次关闭，closed 才允许新测试', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    mocks.close.mockRejectedValueOnce(new TypeError('network disconnected'))
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '取消并关闭测试').trigger('click')
    await flushPromises()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(button(wrapper, '取消并关闭测试').props('disabled')).toBe(true)
    expect(dom().text()).toContain('正在确认运行是否结束')
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('"closing":true')
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(button(wrapper, '取消并关闭测试').props('disabled')).toBe(true)
    expect(mocks.close).toHaveBeenCalledOnce()
    mocks.get.mockResolvedValue(receipt({ status: 'closed', closeStatus: 'closed' }))
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
  })
  it('关闭记录无法保存时不派发关闭，并允许恢复存储后重试', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    const wrapper = render()
    await flushPromises()
    const failedWrite = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('unavailable')
    })
    await button(wrapper, '取消并关闭测试').trigger('click')
    await flushPromises()
    expect(mocks.close).not.toHaveBeenCalled()
    expect(dom().text()).toContain('无法保存关闭记录，未发送请求')
    failedWrite.mockRestore()
    await button(wrapper, '取消并关闭测试').trigger('click')
    await flushPromises()
    expect(mocks.close).toHaveBeenCalledOnce()
  })
  it('旧身份关闭响应迟到不写入新身份或更新新页面', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    let finish!: (value: WorkflowTestReceipt) => void
    mocks.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const wrapper = render({ identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '取消并关闭测试').trigger('click')
    localStorage.setItem('test.auth.session', 'other')
    await wrapper.setProps({ identityVersion: 2 })
    finish(receipt({ status: 'closed', closeStatus: 'closed' }))
    await flushPromises()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('"closing":true')
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['other', 'flow']))
    ).toBeNull()
    expect(dom().text()).not.toContain('开始新测试')
  })
  it('旧关闭请求结束不能解除新身份在途创建的忙碌状态', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    let finishClose!: (value: WorkflowTestReceipt) => void
    let finishCreate!: (value: WorkflowTestReceipt) => void
    mocks.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishClose = resolve
        })
    )
    mocks.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCreate = resolve
        })
    )
    const wrapper = render({ identityVersion: 1 })
    await flushPromises()
    await button(wrapper, '取消并关闭测试').trigger('click')
    localStorage.setItem('test.auth.session', 'other')
    await wrapper.setProps({ identityVersion: 2 })
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(button(wrapper, '查询测试状态').props('disabled')).toBe(true)
    finishClose(receipt({ status: 'closed', closeStatus: 'closed' }))
    await flushPromises()
    expect(button(wrapper, '查询测试状态').props('disabled')).toBe(true)
    finishCreate(receipt())
    await flushPromises()
  })
  it('运行终态但关闭未完成时继续查询，直至资源关闭', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: true
      })
    )
    mocks.get.mockResolvedValue(
      receipt({
        status: 'cancelling',
        runId: 'run:1',
        runStatus: 'completed',
        closeStatus: 'cancelling'
      })
    )
    const wrapper = render()
    await flushPromises()
    const reads = mocks.get.mock.calls.length
    await vi.advanceTimersByTimeAsync(3000)
    await flushPromises()
    expect(mocks.get.mock.calls.length).toBeGreaterThan(reads)
    expect(button(wrapper, '关闭测试并保留记录').props('disabled')).toBe(true)
    expect(mocks.close).not.toHaveBeenCalled()
  })
  it('关闭请求悬挂时查询到关闭，可立即开始新测试且忽略迟到响应', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    let finishClose!: (value: WorkflowTestReceipt) => void
    mocks.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishClose = resolve
        })
    )
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '取消并关闭测试').trigger('click')
    expect(button(wrapper, '查询测试状态').props('disabled')).toBe(false)
    mocks.get.mockResolvedValue(receipt({ status: 'closed', closeStatus: 'closed' }))
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
    await button(wrapper, '开始新测试').trigger('click')
    await flushPromises()
    expect(button(wrapper, '创建并测试').props('loading')).toBe(false)
    finishClose(receipt({ status: 'cancelling', closeStatus: 'cancelling' }))
    await flushPromises()
    expect(button(wrapper, '创建并测试').props('loading')).toBe(false)
    expect(mocks.close).toHaveBeenCalledOnce()
  })
  it('已查询关闭后迟到的非终态回执不能覆盖关闭状态', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    let finishClose!: (value: WorkflowTestReceipt) => void
    mocks.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishClose = resolve
        })
    )
    const wrapper = render()
    await flushPromises()
    await button(wrapper, '取消并关闭测试').trigger('click')
    mocks.get.mockResolvedValue(receipt({ status: 'closed', closeStatus: 'closed' }))
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
    finishClose(receipt({ status: 'cancelling', closeStatus: 'cancelling' }))
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
  })
  it('关闭请求确认成功后迟到的旧查询不能让关闭状态回退', async () => {
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    let finishRead!: (value: WorkflowTestReceipt) => void
    const wrapper = render()
    await flushPromises()
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve
        })
    )
    mocks.close.mockResolvedValueOnce(receipt({ status: 'closed', closeStatus: 'closed' }))
    await button(wrapper, '查询测试状态').trigger('click')
    await button(wrapper, '取消并关闭测试').trigger('click')
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
    finishRead(receipt({ status: 'running', closeStatus: 'open', runId: 'run:1' }))
    await flushPromises()
    expect(button(wrapper, '开始新测试').exists()).toBe(true)
    expect(mocks.close).toHaveBeenCalledOnce()
  })
  it('候选身份变化不沿用旧索引，切换来源保留各自输入草稿', async () => {
    mocks.options.mockImplementation(async (_workflow, source) => ({
      ...options(source),
      capabilitySlots: [
        {
          slot: 'tool',
          type: 'tool',
          required: true,
          candidates: [
            {
              capability: {
                type: 'TOOL',
                capabilityId: 'cap',
                versionId: source.kind === 'draft' && source.draftRevision === 7 ? 'old' : 'new'
              },
              toolDeploymentId: 'deployment',
              toolDeploymentRevision: 1,
              knowledgeRevision: null,
              label: '测试工具'
            }
          ]
        }
      ]
    }))
    const wrapper = render()
    await flushPromises()
    expect(select(wrapper, '测试能力 tool').props('modelValue')).toContain('old')
    await dom().get('textarea[aria-label="测试消息"]').setValue('草稿消息')
    await wrapper.setProps({ draftRevision: 8 })
    await flushPromises()
    expect(select(wrapper, '测试能力 tool').props('modelValue')).toBeUndefined()
    expect(select(wrapper, '测试能力 tool').props('filterable')).toBe(true)
    expect(dom().text()).toContain('之前选择的测试候选已不可用，请重新选择。')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(select(wrapper, '测试能力 tool').props('modelValue')).toBeUndefined()
    expect(dom().text()).toContain('之前选择的测试候选已不可用，请重新选择。')
    const replacement = select(wrapper, '测试能力 tool')
      .findComponent({ name: 'ElOption' })
      .props('value')
    select(wrapper, '测试能力 tool').vm.$emit('update:modelValue', replacement)
    select(wrapper, '测试能力 tool').vm.$emit('change', replacement)
    await flushPromises()
    expect(dom().text()).not.toContain('之前选择的测试候选已不可用，请重新选择。')
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'pub:1')
    await flushPromises()
    await dom().get('textarea[aria-label="测试消息"]').setValue('发布版本消息')
    select(wrapper, '测试目标').vm.$emit('update:modelValue', 'draft')
    await flushPromises()
    expect(dom().get<HTMLTextAreaElement>('textarea[aria-label="测试消息"]').element.value).toBe(
      '草稿消息'
    )
  })
  it.each([
    { status: 400, reply: '' },
    { status: 503, reply: '已核对信息' }
  ])(
    '真实Pending收到 $status 时保留原wait，操作文字不改变结构化回复',
    async ({ status, reply }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const item = {
        interaction_type: 'workflow_input',
        execution_id: 'run:1',
        run_revision: '9007199254740993',
        tool_wait: { action_id: 'action:1', generation: '2' },
        workflow_execution_id: 'workflow:1',
        suspend_ref: 'suspend:1',
        execution_revision: '9007199254740995',
        resume_action_key: 'menu-node',
        card: {
          card_id: 'menu',
          type: 'select',
          title: '请选择测试路径',
          actions: [{ id: 'continue', label: '继续此分支' }]
        }
      }
      mocks.get.mockResolvedValue(receipt({ runId: 'run:1', status: 'waiting' }))
      mocks.history.mockResolvedValue({
        session_id: 'session:1',
        event_cursor: null,
        messages: [],
        pending_interactions: [item],
        collaboration: {}
      })
      const wrapper = render()
      await flushPromises()
      await dom().get('form').trigger('submit')
      await flushPromises()
      expect(dom().text()).toContain('补充说明（可选）')
      await dom().get('textarea[aria-label="待办回复 run:1"]').setValue(reply)
      const pendingFailure = new HttpClientError({ status, userMessage: '受理暂未确认' })
      let rejectReply!: (reason: unknown) => void
      mocks.submit.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectReply = reject
        })
      )
      await button(wrapper, '继续此分支').trigger('click')
      await flushPromises()
      expect(dom().text()).toContain('正在确认原待办回复，请稍候。')
      expect(dom().text()).not.toContain('此回复结果尚未确认，请核对原回复')
      expect(dom().text()).not.toContain('原待办回复结果尚未确认')
      expect(button(wrapper, '核对原回复').attributes('disabled')).toBeDefined()
      expect(button(wrapper, '继续此分支').attributes('disabled')).toBeDefined()
      await vi.advanceTimersByTimeAsync(3000)
      await flushPromises()
      expect(mocks.replyReceipt).not.toHaveBeenCalled()
      rejectReply(pendingFailure)
      await flushPromises()
      expect(mocks.replyReceipt).toHaveBeenCalledTimes(1)
      expect(pendingFailure.hasFeedbackOwner).toBe(true)
      expect(dom().findAll('.el-alert--error')).toHaveLength(0)
      expect(dom().text()).toContain('此回复结果尚未确认，请核对原回复')
      expect(button(wrapper, '核对原回复').attributes('disabled')).toBeUndefined()
      expect(mocks.submit.mock.calls.at(-1)![0]).toMatchObject({
        session_id: 'session:1',
        agent_id: 'agent:1',
        message: '已选择：继续此分支' + (reply ? '\n' + reply : ''),
        context: { end_user_id: 'user:1' },
        hitl_response: {
          execution_id: 'run:1',
          run_revision: '9007199254740993',
          workflow_input: {
            wait: item.tool_wait,
            execution_ref: 'workflow:1',
            suspend_ref: 'suspend:1',
            execution_revision: '9007199254740995',
            action_key: 'menu-node',
            response: {
              schema_id: 'application/json',
              canonical_json: JSON.stringify({ action: 'continue', response: reply })
            }
          }
        }
      })
      let reject!: (reason: unknown) => void
      mocks.history.mockImplementationOnce(
        () =>
          new Promise((_resolve, no) => {
            reject = no
          })
      )
      await button(wrapper, '查询测试状态').trigger('click')
      await flushPromises()
      await wrapper.setProps({ modelValue: false })
      const failure = new HttpClientError({ status: 500, userMessage: '旧查询失败' })
      reject(failure)
      await flushPromises()
      expect(failure.hasFeedbackOwner).toBe(true)
      expect(dom().text()).not.toContain('旧查询失败')
    }
  )
  it('已受理待办暂时消失后再次出现仍不能重复派发', async () => {
    const item = {
      interaction_type: 'user_input',
      execution_id: 'run:1',
      run_revision: '12',
      tool_wait: { action_id: 'action:1', generation: '2' },
      question: '请补充'
    }
    const waitKey = JSON.stringify(['run:1', '12', item.tool_wait, null, null, null, null, null])
    const operation = {
      waitKey,
      inputId: 'input:1',
      testSessionId: 'test:1',
      sessionId: 'session:1',
      runId: 'run:1',
      runRevision: '12',
      actionId: 'action:1',
      generation: '2',
      kind: 'human'
    }
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false,
        replyOperations: [operation]
      })
    )
    mocks.get.mockResolvedValue(receipt({ runId: 'run:1', status: 'waiting' }))
    mocks.replyReceipt.mockResolvedValue({ ...operation, acceptedRevision: '13' })
    const wrapper = render()
    await flushPromises()
    expect(dom().text()).toContain('原待办回复已受理')
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      event_cursor: null,
      messages: [],
      pending_interactions: [{ ...item, run_revision: '13' }],
      collaboration: {}
    })
    await button(wrapper, '查询测试状态').trigger('click')
    await flushPromises()
    expect(
      dom().get<HTMLTextAreaElement>('textarea[aria-label="待办回复 run:1"]').element.disabled
    ).toBe(true)
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(
      sessionStorage.getItem('noewise:workflow-test:' + JSON.stringify(['actor', 'flow']))
    ).toContain('"accepted":true')
  })
  it.each(['missing', 'mismatch', 'error'])(
    '原回复回执 %s 时重开仍锁定且不派发',
    async (outcome) => {
      const item = {
        interaction_type: 'user_input',
        execution_id: 'run:1',
        run_revision: '12',
        tool_wait: { action_id: 'action:1', generation: '2' },
        question: '请补充'
      }
      const waitKey = JSON.stringify(['run:1', '12', item.tool_wait, null, null, null, null, null])
      const operation = {
        waitKey,
        inputId: 'input:1',
        testSessionId: 'test:1',
        sessionId: 'session:1',
        runId: 'run:1',
        runRevision: '12',
        actionId: 'action:1',
        generation: '2',
        kind: 'human'
      }
      sessionStorage.setItem(
        'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
        JSON.stringify({
          requestId: 'request-fixed',
          testSessionId: 'test:1',
          initial: 'submitted',
          closing: false,
          replyOperations: [operation]
        })
      )
      mocks.get.mockResolvedValue(receipt({ runId: 'run:1', status: 'waiting' }))
      mocks.history.mockResolvedValue({
        session_id: 'session:1',
        event_cursor: null,
        messages: [],
        pending_interactions: [item],
        collaboration: {}
      })
      if (outcome === 'mismatch')
        mocks.replyReceipt.mockResolvedValue({
          ...operation,
          inputId: 'other',
          acceptedRevision: '13'
        })
      if (outcome === 'error') mocks.replyReceipt.mockRejectedValue(Error('offline'))
      const wrapper = render()
      await flushPromises()
      await wrapper.setProps({ modelValue: false })
      await wrapper.setProps({ modelValue: true })
      await flushPromises()
      expect(dom().text()).toContain('原待办回复结果尚未确认')
      expect(
        dom().get<HTMLTextAreaElement>('textarea[aria-label="待办回复 run:1"]').element.disabled
      ).toBe(true)
      expect(mocks.submit).not.toHaveBeenCalled()
    }
  )
  it('回复记录无法保存时不发送原回复', async () => {
    const item = {
      interaction_type: 'user_input',
      execution_id: 'run:1',
      run_revision: '12',
      tool_wait: { action_id: 'action:1', generation: '2' },
      question: '请补充'
    }
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false
      })
    )
    mocks.get.mockResolvedValue(receipt({ runId: 'run:1', status: 'waiting' }))
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      event_cursor: null,
      messages: [],
      pending_interactions: [item],
      collaboration: {}
    })
    const wrapper = render()
    await flushPromises()
    await dom().get('textarea[aria-label="待办回复 run:1"]').setValue('保密回复')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('unavailable')
    })
    await button(wrapper, '提交回复').trigger('click')
    await flushPromises()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(dom().text()).toContain('无法保存回复记录')
  })
  it('旧回复记录在同一等待修订变化后仍保持未知锁定', async () => {
    const item = {
      interaction_type: 'user_input',
      execution_id: 'run:1',
      run_revision: '13',
      tool_wait: { action_id: 'action:1', generation: '2' },
      question: '请补充'
    }
    const oldKey = JSON.stringify(['run:1', '12', item.tool_wait, null, null, null, null, null])
    sessionStorage.setItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow']),
      JSON.stringify({
        requestId: 'request-fixed',
        testSessionId: 'test:1',
        initial: 'submitted',
        closing: false,
        replyAttempts: [oldKey]
      })
    )
    mocks.get.mockResolvedValue(receipt({ runId: 'run:1', status: 'waiting' }))
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      event_cursor: null,
      messages: [],
      pending_interactions: [item],
      collaboration: {}
    })
    render()
    await flushPromises()
    expect(
      dom().get<HTMLTextAreaElement>('textarea[aria-label="待办回复 run:1"]').element.disabled
    ).toBe(true)
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(mocks.replyReceipt).not.toHaveBeenCalled()
  })
  it('损坏的恢复记录在关闭重开后仍阻止创建与派发', async () => {
    const key = 'noewise:workflow-test:' + JSON.stringify(['actor', 'flow'])
    sessionStorage.setItem(
      key,
      JSON.stringify({ requestId: 'original', initial: 'submitted', replyAttempts: {} })
    )
    const wrapper = render()
    await flushPromises()
    expect(dom().text()).toContain('无法读取原测试请求')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(dom().text()).toContain('无法读取原测试请求')
    const form = dom().find('form')
    if (form.exists()) await form.trigger('submit')
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })
  it('人工输入回复使用原测试会话的智能体与终端用户身份', async () => {
    const item = {
      interaction_type: 'user_input',
      execution_id: 'run:1',
      run_revision: '12',
      tool_wait: { action_id: 'action:1', generation: '2' },
      question: '请提供补充信息'
    }
    mocks.get.mockResolvedValue(receipt({ runId: 'run:1', status: 'waiting' }))
    mocks.history.mockResolvedValue({
      session_id: 'session:1',
      event_cursor: null,
      messages: [],
      pending_interactions: [item],
      collaboration: {}
    })
    const wrapper = render()
    await flushPromises()
    await dom().get('form').trigger('submit')
    await flushPromises()
    await dom().get('textarea[aria-label="待办回复 run:1"]').setValue('用户补充')
    await button(wrapper, '提交回复').trigger('click')
    await flushPromises()
    const saved = sessionStorage.getItem(
      'noewise:workflow-test:' + JSON.stringify(['actor', 'flow'])
    )!
    const operation = JSON.parse(saved).replyOperations[0]
    expect(saved).not.toContain('用户补充')
    expect(operation).toMatchObject({
      inputId: 'request-fixed',
      kind: 'human',
      runId: 'run:1',
      actionId: 'action:1',
      generation: '2'
    })
    expect(mocks.submit.mock.calls.at(-1)![0]).toMatchObject({
      session_id: 'session:1',
      client_message_id: operation.inputId,
      agent_id: 'agent:1',
      message: '用户补充',
      context: { end_user_id: 'user:1' },
      hitl_response: {
        execution_id: 'run:1',
        run_revision: '12',
        human_input: { wait: item.tool_wait, text: '用户补充' }
      }
    })
  })
})
