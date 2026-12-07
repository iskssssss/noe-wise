import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import {
  ElButton,
  ElFormItem,
  ElInput,
  ElOption,
  ElSelect,
  ElMessageBox,
  ElDrawer
} from 'element-plus'
import { HttpClientError } from '@skillforge/shared/utils/http'
import { clearFeedback } from '@skillforge/shared/feedback'
import WorkflowDetailPage from './WorkflowDetailPage.vue'
vi.mock('../../stores/auth', () => ({
  useAuthStore: () => ({
    user: { tenant_id: '7', sub: '8', permissions: ['foundation.workflows.read'] }
  })
}))

const mocks = vi.hoisted(() => ({
  session: 'test-session',
  get: vi.fn(),
  snapshotGet: vi.fn(),
  history: vi.fn(),
  publicationDetail: vi.fn(),
  definitions: vi.fn(),
  requirementOptions: vi.fn(),
  versions: vi.fn(),
  deployments: vi.fn(),
  listRevisions: vi.fn(),
  install: vi.fn(),
  installReceipt: vi.fn(),
  instances: vi.fn()
}))
vi.mock('../../api', () => ({
  getSessionId: () => mocks.session,
  api: {
    workflowDrafts: {
      get: mocks.get,
      history: mocks.history,
      publicationDetail: mocks.publicationDetail,
      install: mocks.install,
      installWithReceipt: async (requestId: string, id: string, ...args: unknown[]) => {
        const result = await mocks.install(id, ...args)
        return {
          request_id: requestId,
          workflow_id: id,
          instance_id: result.instanceId,
          installation_revision: result.installationRevision
        }
      },
      installReceipt: mocks.installReceipt,
      instances: mocks.instances,
      snapshot: { get: mocks.snapshotGet }
    },
    capabilities: {
      definitions: mocks.definitions,
      listRequirementOptions: mocks.requirementOptions,
      versions: mocks.versions,
      deployments: mocks.deployments
    },
    knowledge: { listRevisions: mocks.listRevisions }
  }
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { workflowId: 'flow' } }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn()
}))
vi.mock('../../components/builder/NodeProperties.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../components/builder/WorkflowTestPanel.vue', () => ({
  default: { template: '<div />' }
}))
vi.mock('@skillforge/shared/components/CodeEditor.vue', () => ({
  default: { template: '<div />' }
}))

const definition = {
  version: '1.0',
  entry: 'start',
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'end', type: 'end' }
  ],
  edges: [{ from: 'start', to: 'end' }],
  meta: { name: 'flow', version: '1.0.0' }
}
let wrapper: ReturnType<typeof mount>
function published(meta: Record<string, unknown>, id = '44', version = 1) {
  mocks.history.mockResolvedValue([
    { definitionVersionId: id, definitionVersion: version, current: true }
  ])
  mocks.publicationDetail.mockResolvedValue({
    workflowId: 'flow',
    definitionVersionId: id,
    definitionVersion: version,
    current: true,
    definition: { ...definition, meta }
  })
}
async function openInstall() {
  wrapper = mount(WorkflowDetailPage, { attachTo: document.body })
  await flushPromises()
  await wrapper
    .findAllComponents(ElButton)
    .find((button) => button.text() === '安装')!
    .trigger('click')
  await flushPromises()
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.instances.mockResolvedValue({ items: [] })
  mocks.requirementOptions.mockImplementation(async () => {
    const definitions = (await mocks.definitions(undefined, 'PUBLISHED')) ?? []
    const toolDefinitions = definitions.filter(
      (definition: { capabilityType: string; defaultVersionId?: string }) =>
        definition.capabilityType === 'TOOL' && definition.defaultVersionId
    )
    const versions = (
      await Promise.all(
        toolDefinitions.map((definition: { id: string }) =>
          mocks.versions(definition.id, 'PUBLISHED')
        )
      )
    ).flat()
    return toolDefinitions.flatMap(
      (definition: { id: string; capabilityKey: string; defaultVersionId: string }) =>
        versions
          .filter((version: { id: string }) => version.id === definition.defaultVersionId)
          .map((version: { id: string; name: string; versionKey: string }) => ({
            id: definition.id,
            capabilityKey: definition.capabilityKey,
            versionId: version.id,
            versionKey: version.versionKey,
            versionName: version.name,
            name: version.name,
            description: '',
            skillEstimatedTokens: null
          }))
    )
  })
  mocks.session = 'test-session'
  sessionStorage.clear()
  clearFeedback()
  window.history.replaceState(null, '')
  mocks.get.mockResolvedValue({
    workflowId: 'flow',
    revision: 1,
    status: 'published',
    activeDefinitionVersionId: 44,
    problems: [],
    definition
  })
  mocks.snapshotGet.mockResolvedValue({ draftRevision: 1, layout: {}, viewport: {} })
  mocks.install.mockResolvedValue({ instanceId: 'instance-1', installationRevision: '2' })
  published({})
})
afterEach(() => {
  vi.restoreAllMocks()
  wrapper?.unmount()
  clearFeedback()
  document.body.innerHTML = ''
})

describe('工作流安装只读取声明的依赖', () => {
  it('更新共享安装回填原参数和提示，取消确认不写入，确认后保留空字符串与false', async () => {
    published({
      config_schema: [
        { key: 'label', type: 'string', default: '默认文本' },
        { key: 'enabled', type: 'boolean', default: true }
      ]
    })
    mocks.instances.mockResolvedValue({
      items: [
        {
          id: '42',
          workflowId: 'flow',
          instanceId: 'flow_7',
          installationRevision: '3',
          config: { label: '', enabled: false },
          customPrompt: '保留的安装提示'
        }
      ]
    })
    const confirmation = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce('cancel')
    await openInstall()
    expect(document.body.textContent).toContain('当前已安装，修订 3')
    expect(document.body.textContent).toContain('已回填安装参数和自定义提示')
    const prompt = wrapper
      .findAllComponents(ElFormItem)
      .find((field) => field.props('label') === '自定义提示')!
      .getComponent(ElInput)
    expect(prompt.props('modelValue')).toBe('保留的安装提示')
    const update = wrapper
      .findAllComponents(ElButton)
      .find((button) => button.text() === '更新共享安装')!
    await update.trigger('click')
    await flushPromises()
    expect(mocks.install).not.toHaveBeenCalled()
    confirmation.mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>)
    await update.trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledOnce()
    expect(mocks.install).toHaveBeenCalledWith(
      'flow',
      '44',
      '3',
      { capabilities: [], workflows: [], agents: [] },
      { label: '', enabled: false },
      '保留的安装提示'
    )
  })
  it('当前安装读取失败不打开空配置表单或派发安装', async () => {
    mocks.instances.mockRejectedValue(new Error('当前安装读取失败'))
    await openInstall()
    expect(document.body.textContent).toContain('当前安装读取失败')
    expect(
      wrapper
        .findAllComponents(ElDrawer)
        .find((drawer) => drawer.props('title') === '安装工作流')!
        .props('modelValue')
    ).toBe(false)
    expect(mocks.install).not.toHaveBeenCalled()
  })
  it('工具版本已选中后接入唯一实例，刷新即可直接安装', async () => {
    published({
      capability_requirements: [
        {
          slot: 'tool',
          label: '查询工具',
          type: 'tool',
          capability_id: 'lookup',
          version_constraint: '*'
        }
      ]
    })
    mocks.definitions.mockResolvedValue([
      { id: '10', capabilityType: 'TOOL', capabilityKey: 'lookup', defaultVersionId: '101' }
    ])
    mocks.versions.mockResolvedValue([
      {
        id: '101',
        definitionId: '10',
        capabilityType: 'TOOL',
        versionKey: '1',
        name: '查询',
        descriptor: {}
      }
    ])
    mocks.deployments.mockResolvedValueOnce([]).mockResolvedValue([
      {
        deploymentKey: 'only',
        toolVersionId: '101',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 3
      }
    ])
    await openInstall()
    expect(
      wrapper
        .findAllComponents(ElFormItem)
        .find((item) => item.props('label') === '查询工具')!
        .getComponent(ElSelect)
        .props('modelValue')
    ).toBe('101')
    await wrapper
      .findAllComponents(ElButton)
      .find((item) => item.text() === '刷新依赖选项')!
      .trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('已选择唯一可用实例')
    await wrapper
      .findAllComponents(ElButton)
      .filter((item) => item.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledWith(
      'flow',
      '44',
      '0',
      expect.objectContaining({
        capabilities: [expect.objectContaining({ tool_deployment_id: 'only' })]
      }),
      expect.anything(),
      expect.anything()
    )
  })
  it('安装时刷新新接入的依赖并保留填写的配置，失败后可重试', async () => {
    published({
      capability_requirements: [
        {
          slot: 'tool',
          label: '查询工具',
          type: 'tool',
          capability_id: 'lookup',
          version_constraint: '*'
        }
      ],
      config_schema: [{ key: 'note', type: 'string', label: '说明' }]
    })
    mocks.definitions
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('目录读取失败'))
      .mockResolvedValue([
        { id: '10', capabilityType: 'TOOL', capabilityKey: 'lookup', defaultVersionId: '101' }
      ])
    mocks.versions.mockResolvedValue([
      {
        id: '101',
        definitionId: '10',
        capabilityType: 'TOOL',
        versionKey: '1.0.0',
        name: '查询',
        descriptor: {}
      }
    ])
    mocks.deployments.mockResolvedValue([
      {
        deploymentKey: 'only',
        toolVersionId: '101',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 3
      }
    ])
    await openInstall()
    const note = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '说明（可选）')!
      .getComponent(ElInput)
    note.vm.$emit('update:modelValue', '保留内容')
    await flushPromises()
    const refresh = wrapper
      .findAllComponents(ElButton)
      .find((button) => button.text() === '刷新依赖选项')!
    await refresh.trigger('click')
    await flushPromises()
    expect(note.props('modelValue')).toBe('保留内容')
    await refresh.trigger('click')
    await flushPromises()
    expect(note.props('modelValue')).toBe('保留内容')
    expect(
      wrapper
        .findAllComponents(ElFormItem)
        .find((item) => item.props('label') === '查询工具')!
        .getComponent(ElSelect)
        .props('modelValue')
    ).toBe('101')
    await wrapper
      .findAllComponents(ElButton)
      .filter((item) => item.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledWith(
      'flow',
      '44',
      '0',
      expect.objectContaining({
        capabilities: [expect.objectContaining({ tool_deployment_id: 'only' })]
      }),
      expect.objectContaining({ note: '保留内容' }),
      expect.anything()
    )
  })
  it('必填工具唯一版本和实例自动绑定，可选槽保持未选择', async () => {
    published({
      capability_requirements: [
        {
          slot: 'required',
          label: '必填工具',
          type: 'tool',
          capability_id: 'lookup',
          version_constraint: '*'
        },
        {
          slot: 'optional',
          label: '可选工具',
          type: 'tool',
          capability_id: 'lookup',
          version_constraint: '*',
          required: false
        }
      ]
    })
    mocks.definitions.mockResolvedValue([
      { id: '10', capabilityType: 'TOOL', capabilityKey: 'lookup', defaultVersionId: '101' }
    ])
    mocks.versions.mockResolvedValue([
      {
        id: '101',
        definitionId: '10',
        capabilityType: 'TOOL',
        versionKey: '1.0.0',
        name: '查询',
        descriptor: {}
      }
    ])
    mocks.deployments.mockResolvedValue([
      {
        deploymentKey: 'only',
        toolVersionId: '101',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 3
      }
    ])
    await openInstall()
    const required = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '必填工具')!
    const optional = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '可选工具')!
    expect(required.getComponent(ElSelect).props('modelValue')).toBe('101')
    expect(required.findAllComponents(ElSelect)).toHaveLength(1)
    expect(optional.getComponent(ElSelect).props('modelValue')).toBeUndefined()
    await wrapper
      .findAllComponents(ElButton)
      .filter((item) => item.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install.mock.calls[0]![2]).toBe('0')
    expect(mocks.install.mock.calls[0]![3]).toEqual({
      capabilities: [
        {
          slot: 'required',
          capability: { type: 'TOOL', capabilityId: '10', versionId: '101' },
          tool_deployment_id: 'only',
          tool_deployment_revision: 3
        }
      ],
      workflows: [],
      agents: []
    })
  })
  it('使用当前能力版本安装时可选同一工具定义的旧部署', async () => {
    published({
      capability_requirements: [
        {
          slot: 'tool',
          label: '查询工具',
          type: 'tool',
          capability_id: 'lookup',
          version_constraint: '2.x'
        }
      ]
    })
    mocks.requirementOptions.mockResolvedValue([
      {
        id: '10',
        capabilityKey: 'lookup',
        versionId: '102',
        versionKey: '2.0.0',
        versionName: '查询 V2',
        name: '查询',
        description: '',
        skillEstimatedTokens: null
      }
    ])
    mocks.deployments.mockResolvedValue([
      {
        deploymentKey: 'original-lookup',
        toolVersionId: '101',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 3
      },
      {
        deploymentKey: 'recent-lookup',
        toolVersionId: '102',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 1
      },
      {
        deploymentKey: 'unrelated-tool',
        toolVersionId: '201',
        toolDefinitionId: '20',
        providerType: 'MCP',
        revision: 1
      }
    ])

    await openInstall()
    const field = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '查询工具')!
    const selects = field.findAllComponents(ElSelect)
    expect(selects[0]!.props('modelValue')).toBe('102')
    const deployments = selects.find((select) => select.props('placeholder') === '选择工具部署')!
    expect(deployments.findAllComponents(ElOption).map((item) => item.props('value'))).toEqual([
      'original-lookup',
      'recent-lookup'
    ])
    deployments.vm.$emit('update:modelValue', 'original-lookup')
    await flushPromises()
    await wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith(
      'flow',
      '44',
      '0',
      {
        capabilities: [
          {
            slot: 'tool',
            capability: { type: 'TOOL', capabilityId: '10', versionId: '102' },
            tool_deployment_id: 'original-lookup',
            tool_deployment_revision: 3
          }
        ],
        workflows: [],
        agents: []
      },
      {},
      ''
    )
  })
  it('工具有多个实例时保留实例选择并阻止未选择的安装', async () => {
    published({
      capability_requirements: [
        { slot: 's', label: '工具', type: 'tool', capability_id: 'lookup', version_constraint: '*' }
      ]
    })
    mocks.definitions.mockResolvedValue([
      { id: '10', capabilityType: 'TOOL', capabilityKey: 'lookup', defaultVersionId: '101' }
    ])
    mocks.versions.mockResolvedValue([
      {
        id: '101',
        definitionId: '10',
        capabilityType: 'TOOL',
        versionKey: '1.0.0',
        name: '查询',
        descriptor: {}
      }
    ])
    mocks.deployments.mockResolvedValue(
      ['a', 'b'].map((key) => ({
        deploymentKey: key,
        toolVersionId: '101',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 1
      }))
    )
    await openInstall()
    const field = wrapper
      .findAllComponents(ElFormItem)
      .find((item) => item.props('label') === '工具')!
    expect(field.findAllComponents(ElSelect)).toHaveLength(2)
    await wrapper
      .findAllComponents(ElButton)
      .filter((item) => item.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).not.toHaveBeenCalled()
  })
  it('安装成功仅提示一次，关闭顶部消息后仍保留精确安装回执', async () => {
    await openInstall()
    await wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledOnce()
    const result = wrapper.get('[aria-label="工作流安装结果"]')
    expect(result.text()).toContain('能力挂载 → 添加能力')
    expect(result.get('details').attributes('open')).toBeUndefined()
    expect(document.querySelectorAll('.el-message--success')).toHaveLength(1)
    expect(document.querySelector('.el-message--success')?.textContent).toContain('工作流已安装')
    expect(wrapper.find('[aria-label="工作流安装结果"] details p').text()).toBe(
      '已安装实例 instance-1 · 安装修订 2'
    )
    clearFeedback()
    await flushPromises()
    expect(document.querySelectorAll('.el-message')).toHaveLength(0)
    expect(wrapper.find('[aria-label="工作流安装结果"] details p').text()).toBe(
      '已安装实例 instance-1 · 安装修订 2'
    )
    expect(
      wrapper.findAllComponents(ElButton).some((button) => button.text() === '选择智能体')
    ).toBe(true)
  })

  it.each(['string', 'textarea'])(
    '正式安装保留主动清空的可选%s，而未修改字段保留默认值',
    async (type) => {
      published({
        config_schema: [
          { key: 'cleared', type, label: '清空内容', default: '原默认内容' },
          { key: 'untouched', type, label: '保留内容', default: '保留默认内容' }
        ]
      })
      await openInstall()
      const input = wrapper
        .findAllComponents(ElFormItem)
        .find((field) => field.props('label') === '清空内容（可选）')!
        .findComponent(ElInput)
      expect(input.props('modelValue')).toBe('原默认内容')
      await input.find(type === 'textarea' ? 'textarea' : 'input').setValue('')
      await wrapper
        .findAllComponents(ElButton)
        .filter((button) => button.text() === '安装')
        .at(-1)!
        .trigger('click')
      await flushPromises()
      expect(mocks.install).toHaveBeenCalledExactlyOnceWith(
        'flow',
        '44',
        '0',
        { capabilities: [], workflows: [], agents: [] },
        { cleared: '', untouched: '保留默认内容' },
        ''
      )
    }
  )

  it.each(['', '   '])('正式安装的必填文本清空或空白时阻断提交：%j', async (value) => {
    published({
      config_schema: [
        {
          key: 'required',
          type: 'string',
          label: '必填内容',
          required: true,
          default: '原默认内容'
        }
      ]
    })
    await openInstall()
    const input = wrapper
      .findAllComponents(ElFormItem)
      .find((field) => field.props('label') === '必填内容（必填）')!
      .findComponent(ElInput)
    await input.find('input').setValue(value)
    await wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).not.toHaveBeenCalled()
  })

  it('安装超时后保留未决状态，只读核对不会重新安装或解锁重复提交', async () => {
    published({ config_schema: [{ key: 'note', type: 'string', label: '说明' }] })
    mocks.install.mockRejectedValueOnce(
      new HttpClientError({ status: 408, userMessage: '安装请求超时' })
    )
    mocks.installReceipt.mockResolvedValue(undefined)
    await openInstall()
    const input = wrapper
      .findAllComponents(ElFormItem)
      .find((field) => field.props('label') === '说明（可选）')!
      .findComponent(ElInput)
    input.vm.$emit('update:modelValue', '超时后保留草稿')
    await flushPromises()
    const install = wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
    await install.trigger('click')
    await flushPromises()
    expect(input.props('modelValue')).toBe('超时后保留草稿')
    expect(install.props('disabled')).toBe(true)
    expect(document.body.textContent).toContain('安装结果尚未确认，已停止重复提交')
    await wrapper
      .findAllComponents(ElButton)
      .find((button) => button.text() === '核对原安装')!
      .trigger('click')
    await flushPromises()
    expect(mocks.installReceipt).toHaveBeenCalledTimes(1)
    expect(mocks.install).toHaveBeenCalledTimes(1)
    expect(install.props('disabled')).toBe(true)
    expect(document.body.textContent).toContain('尚未查到匹配的原安装回执，结果仍待核对')
    await install.trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledTimes(1)
  })

  it('发布冲突保留表单，仅在显式重新加载后允许提交新版本', async () => {
    const first = '9007199254740993'
    const second = '9007199254740997'
    published({ config_schema: [{ key: 'note', type: 'string', label: '第一版说明' }] }, first)
    mocks.install.mockRejectedValueOnce(
      new HttpClientError({
        status: 409,
        code: 'WORKFLOW_PUBLICATION_CHANGED',
        userMessage: '工作流已有新的发布版本'
      })
    )
    await openInstall()
    expect(document.body.textContent).toContain('已加载发布修订 1')
    const button = (name: string) =>
      wrapper
        .findAllComponents(ElButton)
        .filter((item) => item.text() === name)
        .at(-1)!
    const input = wrapper
      .findAllComponents(ElFormItem)
      .find((field) => field.props('label') === '第一版说明（可选）')!
      .findComponent(ElInput)
    await input.find('input').setValue('原表单未提交内容')
    const install = button('安装')
    published(
      { config_schema: [{ key: 'new_note', type: 'string', label: '第二版说明' }] },
      second,
      2
    )
    await install.trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith(
      'flow',
      first,
      '0',
      { capabilities: [], workflows: [], agents: [] },
      { note: '原表单未提交内容' },
      ''
    )
    expect(input.props('modelValue')).toBe('原表单未提交内容')
    expect(install.props('disabled')).toBe(true)
    expect(mocks.history).toHaveBeenCalledTimes(1)
    expect(mocks.installReceipt).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
    expect(document.body.textContent).toContain('请重新加载发布版本后再提交安装')

    const confirmation = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce('cancel')
    const reload = button('重新加载发布版本')
    await reload.trigger('click')
    await flushPromises()
    expect(mocks.history).toHaveBeenCalledTimes(1)
    expect(input.props('modelValue')).toBe('原表单未提交内容')
    expect(install.props('disabled')).toBe(true)

    confirmation.mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>)
    await reload.trigger('click')
    await flushPromises()
    expect(mocks.publicationDetail).toHaveBeenLastCalledWith('flow', second)
    expect(mocks.install).toHaveBeenCalledTimes(1)
    expect(install.props('disabled')).toBe(false)
    expect(document.body.textContent).toContain('已加载发布修订 2')
    const nextInput = wrapper
      .findAllComponents(ElFormItem)
      .find((field) => field.props('label') === '第二版说明（可选）')!
      .findComponent(ElInput)
    await nextInput.find('input').setValue('核对后的新配置')
    await install.trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledTimes(2)
    expect(mocks.install).toHaveBeenLastCalledWith(
      'flow',
      second,
      '0',
      { capabilities: [], workflows: [], agents: [] },
      { new_note: '核对后的新配置' },
      ''
    )
  })

  it('共享安装修订冲突保留本地配置，确认重新加载后以实际安装修订回填', async () => {
    published({ config_schema: [{ key: 'threshold', type: 'integer', label: '阈值' }] })
    const existing = {
      id: '42',
      workflowId: 'flow',
      instanceId: 'flow_7',
      installationRevision: '3',
      config: { threshold: 500 },
      customPrompt: '原安装备注'
    }
    mocks.instances.mockResolvedValue({ items: [existing] })
    mocks.install.mockRejectedValueOnce(
      new HttpClientError({
        status: 409,
        code: 'WORKFLOW_INSTALLATION_CHANGED',
        userMessage: '共享安装已更新'
      })
    )
    const confirmation = vi
      .spyOn(ElMessageBox, 'confirm')
      .mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>)
    await openInstall()
    const button = (name: string) =>
      wrapper
        .findAllComponents(ElButton)
        .filter((item) => item.text() === name)
        .at(-1)!
    const field = (name: string) =>
      wrapper
        .findAllComponents(ElFormItem)
        .find((item) => item.props('label') === name)!
        .getComponent(ElInput)
    const threshold = () => field('阈值（可选）')
    const prompt = () => field('自定义提示')
    expect(document.body.textContent).toContain('当前已安装，修订 3')
    await threshold().get('input').setValue('900')
    await prompt().get('textarea').setValue('本地未提交备注')
    mocks.instances.mockResolvedValue({
      items: [
        {
          ...existing,
          installationRevision: '4',
          config: { threshold: 1000 },
          customPrompt: '同事已保存的备注'
        }
      ]
    })
    const update = button('更新共享安装')
    await update.trigger('click')
    await flushPromises()

    expect(threshold().props('modelValue')).toBe('900')
    expect(prompt().props('modelValue')).toBe('本地未提交备注')
    expect(update.props('disabled')).toBe(true)
    expect
      .soft(mocks.install)
      .toHaveBeenCalledExactlyOnceWith(
        'flow',
        '44',
        '3',
        { capabilities: [], workflows: [], agents: [] },
        { threshold: 900 },
        '本地未提交备注'
      )
    expect.soft(sessionStorage.length).toBe(0)
    expect(mocks.installReceipt).not.toHaveBeenCalled()
    expect(mocks.instances).toHaveBeenCalledOnce()
    await update.trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledOnce()

    const reload = button('重新加载安装配置')
    confirmation.mockRejectedValueOnce('cancel')
    await reload.trigger('click')
    await flushPromises()
    expect(mocks.instances).toHaveBeenCalledOnce()
    expect(threshold().props('modelValue')).toBe('900')
    expect(prompt().props('modelValue')).toBe('本地未提交备注')
    expect(update.props('disabled')).toBe(true)

    await reload.trigger('click')
    await flushPromises()
    expect(mocks.instances).toHaveBeenCalledTimes(2)
    expect(mocks.install).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain('当前已安装，修订 4')
    expect(threshold().props('modelValue')).toBe('1000')
    expect(prompt().props('modelValue')).toBe('同事已保存的备注')
    expect(update.props('disabled')).toBe(false)
  })

  it('重新进入时自动核对原安装回执，不重复安装', async () => {
    published({})
    mocks.install.mockRejectedValueOnce(new HttpClientError({ status: 0, userMessage: '连接中断' }))
    await openInstall()
    await wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    const key = `noewise:workflow-install:${JSON.stringify([JSON.stringify(['7', '8']), 'flow'])}`
    const requestId = sessionStorage.getItem(key)!
    expect(requestId).toBeTruthy()
    wrapper.unmount()
    mocks.session = 'new-login-session'
    mocks.installReceipt.mockResolvedValue({
      request_id: requestId,
      workflow_id: 'flow',
      instance_id: 'flow_7',
      installation_revision: '1'
    })
    wrapper = mount(WorkflowDetailPage, { attachTo: document.body })
    await flushPromises()
    expect(mocks.installReceipt).toHaveBeenCalledExactlyOnceWith('flow', requestId)
    expect(document.body.textContent).toContain('已安装实例 flow_7')
    expect(sessionStorage.getItem(key)).toBeNull()
    expect(mocks.install).toHaveBeenCalledTimes(1)
  })

  it('无能力槽时无需能力目录或部署权限，并保留明确失败后的安装配置供重试', async () => {
    published({ config_schema: [{ key: 'note', type: 'string', label: '说明' }] })
    mocks.definitions.mockRejectedValue(new Error('无权读取能力目录'))
    mocks.deployments.mockRejectedValue(new Error('无权读取工具部署'))
    mocks.install
      .mockRejectedValueOnce(
        new HttpClientError({
          status: 422,
          code: 'WORKFLOW_INSTALL_REJECTED',
          userMessage: '配置未被接受'
        })
      )
      .mockResolvedValueOnce({ instanceId: 'instance-1', installationRevision: '2' })
    await openInstall()
    expect(mocks.publicationDetail).toHaveBeenCalledExactlyOnceWith('flow', '44')
    expect(mocks.definitions).not.toHaveBeenCalled()
    expect(mocks.versions).not.toHaveBeenCalled()
    expect(mocks.deployments).not.toHaveBeenCalled()
    const input = wrapper
      .findAllComponents(ElFormItem)
      .find((field) => field.props('label') === '说明（可选）')!
      .findComponent(ElInput)
    input.vm.$emit('update:modelValue', '保留安装草稿')
    await flushPromises()
    const install = wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
    await install.trigger('click')
    await flushPromises()
    expect(input.props('modelValue')).toBe('保留安装草稿')
    expect(install.props('disabled')).toBe(false)
    await install.trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledTimes(2)
    expect(mocks.install).toHaveBeenLastCalledWith(
      'flow',
      '44',
      '0',
      { capabilities: [], workflows: [], agents: [] },
      { note: '保留安装草稿' },
      ''
    )
  })

  it('仅查询声明且有当前发布版本的能力，不被无关能力版本读取失败阻断', async () => {
    published({
      capability_requirements: [
        {
          slot: 'lookup',
          type: 'tool',
          capability_id: 'lookup_key',
          version_constraint: '1.x',
          label: '查询'
        }
      ]
    })
    mocks.requirementOptions.mockResolvedValue([
      {
        id: '10',
        capabilityKey: 'lookup_key',
        versionId: '101',
        versionKey: '1.2.0',
        versionName: '查询版本',
        name: '查询',
        description: '',
        skillEstimatedTokens: null
      },
      {
        id: '11',
        capabilityKey: 'unrelated',
        versionId: '111',
        versionKey: '1.2.0',
        versionName: '无关版本',
        name: '无关',
        description: '',
        skillEstimatedTokens: null
      },
      {
        id: '12',
        capabilityKey: 'lookup_key',
        versionId: '121',
        versionKey: '2.0.0',
        versionName: '不匹配版本',
        name: '查询',
        description: '',
        skillEstimatedTokens: null
      }
    ])
    mocks.deployments.mockResolvedValue([])
    await openInstall()
    expect(mocks.requirementOptions).toHaveBeenCalledExactlyOnceWith('TOOL')
    expect(mocks.definitions).not.toHaveBeenCalled()
    expect(mocks.versions).not.toHaveBeenCalled()
    expect(mocks.deployments).toHaveBeenCalledExactlyOnceWith('ACTIVE')
    const picker = wrapper
      .findAllComponents(ElSelect)
      .find((select) => select.props('placeholder') === '选择已发布能力版本')!
    expect(picker.exists()).toBe(true)
    picker.vm.$emit('update:modelValue', '101')
    await flushPromises()
    expect(picker.props('modelValue')).toBe('101')
  })

  it('混合工具和知识槽保持精确版本、名称及工具定义匹配', async () => {
    published({
      capability_requirements: [
        {
          slot: 'tool',
          label: '工具槽',
          type: 'tool',
          capability_id: 'lookup',
          version_constraint: '1.x'
        },
        {
          slot: 'docs',
          label: '知识槽',
          type: 'knowledge_source',
          capability_id: 'docs',
          version_constraint: '*'
        }
      ]
    })
    mocks.requirementOptions.mockResolvedValue([
      {
        id: '10',
        capabilityKey: 'lookup',
        versionId: '101',
        versionKey: '1.2.0',
        versionName: '工具版本名',
        name: '工具定义名',
        description: '',
        skillEstimatedTokens: null
      },
      {
        id: '11',
        capabilityKey: 'lookup',
        versionId: '102',
        versionKey: '2.0.0',
        versionName: '不符合约束',
        name: '工具定义名',
        description: '',
        skillEstimatedTokens: null
      }
    ])
    mocks.definitions.mockResolvedValue([
      {
        id: '20',
        capabilityType: 'KNOWLEDGE_SOURCE',
        capabilityKey: 'docs',
        defaultVersionId: '201'
      }
    ])
    mocks.versions.mockResolvedValue([
      {
        id: '201',
        definitionId: '20',
        capabilityType: 'KNOWLEDGE_SOURCE',
        versionKey: '1.0.0',
        name: '知识版本',
        descriptor: { source_id: 'source-1' }
      }
    ])
    mocks.deployments.mockResolvedValue([
      {
        deploymentKey: 'unrelated',
        toolVersionId: '102',
        toolDefinitionId: '11',
        providerType: 'MCP',
        revision: 1
      },
      {
        deploymentKey: 'current',
        toolVersionId: '101',
        toolDefinitionId: '10',
        providerType: 'MCP',
        revision: 2
      }
    ])
    mocks.listRevisions.mockResolvedValue({
      items: [{ status: 'published', capability_version_id: '201', revision: 3 }]
    })
    await openInstall()
    expect(mocks.requirementOptions).toHaveBeenCalledExactlyOnceWith('TOOL')
    expect(mocks.versions).toHaveBeenCalledExactlyOnceWith('20', 'PUBLISHED')
    expect(wrapper.findAllComponents(ElOption).map((option) => option.props('label'))).toContain(
      '工具版本名 · 1.2.0'
    )
    expect(
      wrapper.findAllComponents(ElOption).map((option) => option.props('label'))
    ).not.toContain('不符合约束 · 2.0.0')
    await wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledWith(
      'flow',
      '44',
      '0',
      expect.objectContaining({
        capabilities: expect.arrayContaining([
          expect.objectContaining({
            slot: 'tool',
            capability: { type: 'TOOL', capabilityId: '10', versionId: '101' },
            tool_deployment_id: 'current',
            tool_deployment_revision: 2
          }),
          expect.objectContaining({
            slot: 'docs',
            capability: { type: 'KNOWLEDGE_SOURCE', capabilityId: '20', versionId: '201' },
            knowledge_revision: 3
          })
        ])
      }),
      expect.anything(),
      expect.anything()
    )
  })

  it('仅知识槽读取对应发布修订，跳过工具部署目录', async () => {
    published({
      capability_requirements: [
        {
          slot: 'docs',
          type: 'knowledge_source',
          capability_id: 'docs_key',
          version_constraint: '*',
          label: '文档'
        }
      ]
    })
    mocks.definitions.mockResolvedValue([
      {
        id: '20',
        capabilityType: 'KNOWLEDGE_SOURCE',
        capabilityKey: 'docs_key',
        defaultVersionId: '201'
      }
    ])
    mocks.versions.mockResolvedValue([
      {
        id: '201',
        definitionId: '20',
        capabilityType: 'KNOWLEDGE_SOURCE',
        versionKey: '1.0.0',
        name: '文档',
        descriptor: { source_id: 'source-1' }
      }
    ])
    mocks.listRevisions.mockResolvedValue({
      items: [{ status: 'published', capability_version_id: '201', revision: 3 }]
    })
    mocks.deployments.mockRejectedValue(new Error('无权读取工具部署'))
    await openInstall()
    expect(mocks.deployments).not.toHaveBeenCalled()
    expect(mocks.listRevisions).toHaveBeenCalledExactlyOnceWith('source-1')
    const picker = wrapper
      .findAllComponents(ElSelect)
      .find((select) => select.props('placeholder') === '选择已发布能力版本')!
    picker.vm.$emit('update:modelValue', '201')
    await flushPromises()
    await wrapper
      .findAllComponents(ElButton)
      .filter((button) => button.text() === '安装')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(mocks.install).toHaveBeenCalledWith(
      'flow',
      '44',
      '0',
      {
        capabilities: [
          {
            slot: 'docs',
            capability: {
              type: 'KNOWLEDGE_SOURCE',
              capabilityId: '20',
              versionId: '201'
            },
            knowledge_revision: 3
          }
        ],
        workflows: [],
        agents: []
      },
      {},
      ''
    )
  })
})
