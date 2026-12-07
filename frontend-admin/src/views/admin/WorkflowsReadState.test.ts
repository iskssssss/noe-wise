import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { ElButton } from 'element-plus'
import type { WorkflowDraftListItem } from '../../api/workflowDrafts'
import WorkflowsPage from './WorkflowsPage.vue'

const list = vi.hoisted(() => vi.fn())
vi.mock('../../api', () => ({ api: { workflowDrafts: { list } } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  list.mockReset()
})

it('区分首次读取失败、筛选无匹配、刷新失败和已确认的空列表', async () => {
  let failFirstRead!: (reason: Error) => void
  list.mockReturnValueOnce(new Promise((_, reject) => (failFirstRead = reject)))
  wrapper = mount(WorkflowsPage, { global: { stubs: { RouterLink: RouterLinkStub } } })
  const page = wrapper
  const refresh = async () => {
    await page
      .findAllComponents(ElButton)
      .find((button) => button.text() === '刷新')!
      .trigger('click')
    await flushPromises()
  }
  await flushPromises()
  expect(page.text()).toContain('正在读取工作流')
  expect(page.text()).not.toContain('0 项工作流')

  failFirstRead(new Error('连接中断'))
  await flushPromises()
  expect(page.text()).toContain('工作流列表尚未读取成功')
  expect(page.text()).not.toContain('尚无工作流')
  expect(page.text()).not.toContain('0 项工作流')

  const row: WorkflowDraftListItem = {
    workflowId: 'order-review',
    name: '订单复核流程',
    description: '',
    revision: 1,
    activeDefinitionVersionId: null,
    status: 'draft'
  }
  list.mockResolvedValueOnce({ total: 1, items: [row] })
  await refresh()
  expect(page.text()).toContain(row.name)
  expect(page.text()).toContain('1 项工作流')
  const search = page.get('input[aria-label="搜索工作流"]')
  await search.setValue('没有匹配的名称')
  expect(page.text()).toContain('没有匹配的工作流，请调整筛选条件')
  await search.setValue('  ')

  list.mockRejectedValueOnce(new Error('连接中断'))
  await refresh()
  expect(page.text()).toContain('工作流列表刷新失败，以下保留上次读取的结果')
  expect(page.text()).toContain(row.name)

  list.mockResolvedValueOnce({ total: 0, items: [] })
  await refresh()
  expect(page.text()).toContain('尚无工作流')
  expect(page.text()).toContain('0 项工作流')
  expect(page.text()).not.toContain('工作流列表刷新失败')
})
