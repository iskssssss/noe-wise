import { describe, expect, it, vi } from 'vitest'
import { createWorkflowDraftApi } from './workflowDrafts'

const summary = {
  definition_version_id: '44',
  definition_version: 2,
  capability_version_id: '77',
  created_at: '2026-10-29T00:00:00Z',
  current: true
}
it('工作流创建回执以服务端身份解析并支持空查询结果', async () => {
  const wire = {
    request_id: 'request-1',
    draft: {
      workflow_id: 'workflow-server',
      status: 'draft',
      revision: 1,
      active_definition_version_id: null,
      definition: {},
      problems: []
    }
  }
  const post = vi.fn().mockResolvedValue(wire)
  const get = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(wire)
  const api = createWorkflowDraftApi({ get, post, put: vi.fn() })
  expect(await api.createWithReceipt('request-1', { meta: {} })).toMatchObject({
    requestId: 'request-1',
    draft: { workflowId: 'workflow-server' }
  })
  expect(post).toHaveBeenCalledWith(
    '/builder/workflows/create-with-receipt',
    { request_id: 'request-1', definition: { meta: {} } },
    { retryOnUnauthorized: false }
  )
  expect(await api.createReceipt('request-1')).toBeUndefined()
  expect(await api.createReceipt('request-1')).toMatchObject({
    requestId: 'request-1',
    draft: { workflowId: 'workflow-server' }
  })
})

describe('工作流发布摘要与按版本详情读取', () => {
  it('安装按抽屉已读取的版本提交且关闭自动重发，历史回执仍按原请求查询', async () => {
    const get = vi.fn().mockResolvedValue(undefined)
    const post = vi.fn()
    const api = createWorkflowDraftApi({ get, post, put: vi.fn() })
    const bindings = { capabilities: [], workflows: [], agents: [] }
    await api.installWithReceipt(
      'request-1',
      'flow/1',
      '9007199254740993',
      '9007199254740995',
      bindings,
      {},
      ''
    )
    expect(post).toHaveBeenCalledExactlyOnceWith(
      '/builder/workflows/install-with-receipt',
      {
        request_id: 'request-1',
        workflow_id: 'flow/1',
        expected_definition_version_id: '9007199254740993',
        expected_installation_revision: '9007199254740995',
        payload: { config: {}, custom_prompt: '', bindings }
      },
      { retryOnUnauthorized: false }
    )
    expect(await api.installReceipt('flow/1', 'request+1')).toBeUndefined()
    expect(get).toHaveBeenCalledExactlyOnceWith(
      '/builder/workflows/install-with-receipt/result?workflow_id=flow%2F1&request_id=request%2B1'
    )
  })

  it('组合命令不自动重发，原回执以精确身份读取', async () => {
    const get = vi.fn().mockResolvedValue(undefined)
    const post = vi.fn().mockResolvedValue({ status: 'PROCESSING' })
    const api = createWorkflowDraftApi({ get, post, put: vi.fn() })
    const command = {
      request_id: 'request-1',
      workflow_id: 'flow',
      revision: 2,
      definition: {},
      layout: {},
      viewport: {}
    }
    await api.saveAndPublish(command)
    expect(post).toHaveBeenCalledWith('/builder/workflows/save-and-publish', command, {
      retryOnUnauthorized: false
    })
    expect(await api.saveAndPublishResult('flow/1', 'request+1')).toBeUndefined()
    expect(get).toHaveBeenCalledWith(
      '/builder/workflows/save-and-publish/result?workflow_id=flow%2F1&request_id=request%2B1'
    )
  })

  it('组合发布拒绝时保留服务端问题的位置供页面定位', async () => {
    const post = vi.fn().mockResolvedValue({
      request_id: 'r',
      workflow_id: 'flow',
      status: 'REJECTED',
      error_detail: {
        message: '校验失败',
        problems: [
          {
            code: 'WF',
            severity: 'error',
            object_ref: 'node:start',
            field_path: 'type',
            message: '节点错误'
          }
        ]
      }
    })
    const api = createWorkflowDraftApi({ get: vi.fn(), post, put: vi.fn() })
    const result = await api.saveAndPublish({
      request_id: 'r',
      workflow_id: 'flow',
      revision: 1,
      definition: {},
      layout: {},
      viewport: {}
    })
    expect(result?.error_detail).toMatchObject({
      problems: [{ objectRef: 'node:start', fieldPath: 'type' }]
    })
  })
  it('历史只映射摘要，详情按工作流及精确版本读取完整定义', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ items: [summary] })
      .mockResolvedValueOnce({
        ...summary,
        workflow_id: 'flow/中文',
        definition: { entry: 'start', nodes: [] }
      })
    const api = createWorkflowDraftApi({ get, post: vi.fn(), put: vi.fn() })
    const history = await api.history('flow/中文')
    expect(get).toHaveBeenNthCalledWith(
      1,
      '/builder/workflows/history?workflowId=flow%2F%E4%B8%AD%E6%96%87',
      undefined
    )
    expect(history).toEqual([
      {
        definitionVersionId: '44',
        definitionVersion: 2,
        capabilityVersionId: '77',
        createdAt: summary.created_at,
        current: true
      }
    ])
    expect(history[0]).not.toHaveProperty('definition')
    const detail = await api.publicationDetail('flow/中文', '44')
    expect(get).toHaveBeenNthCalledWith(
      2,
      '/builder/workflows/history/detail?workflowId=flow%2F%E4%B8%AD%E6%96%87&definitionVersionId=44'
    )
    expect(detail).toEqual({
      ...history[0],
      workflowId: 'flow/中文',
      definition: { entry: 'start', nodes: [] }
    })
  })

  it('安装实例使用精确字符串主键，拒绝数字形式防止精度丢失', async () => {
    const get = vi.fn().mockResolvedValueOnce({
      total: 1,
      items: [
        {
          id: '9007199254740999',
          instance_id: 'flow_1',
          workflow_id: 'flow',
          definition_version_id: '9007199254741001',
          installation_revision: 1,
          capability_version_id: '9007199254741003',
          status: 'published',
          created_at: ''
        }
      ]
    })
    const api = createWorkflowDraftApi({ get, post: vi.fn(), put: vi.fn() })
    expect((await api.instances()).items[0]).toMatchObject({
      id: '9007199254740999',
      definitionVersionId: '9007199254741001'
    })
    get.mockResolvedValueOnce({
      total: 1,
      items: [{ id: Number('9007199254740999'), definition_version_id: '9' }]
    })
    await expect(api.instances()).rejects.toThrow('能力标识无效')
  })
})
