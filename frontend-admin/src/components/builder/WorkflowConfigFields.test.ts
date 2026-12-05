import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { ElInput } from 'element-plus'
import WorkflowConfigFields from './WorkflowConfigFields.vue'

describe('安装参数数字字段', () => {
  it.each(['default', 'min', 'max'] as const)('%s 保留无法精确保存的输入', async (key) => {
    const raw = JSON.stringify([{ key: 'threshold', type: 'number', [key]: 999 }])
    const wrapper = mount(WorkflowConfigFields, { props: { modelValue: raw } })
    try {
      const input = wrapper.get<HTMLInputElement>(`input[data-config-number="0.${key}"]`)
      await input.setValue('999.9999999999999999')
      await input.trigger('blur')
      expect(input.element.value).toBe('999.9999999999999999')
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      expect(wrapper.emitted('problems-change')?.at(-1)).toEqual([
        [
          expect.objectContaining({
            fieldPath: `config_schema[0].${key}`,
            message: expect.stringContaining('无法精确提交')
          })
        ]
      ])

      await input.setValue('999.99')
      const corrected = wrapper.emitted<[string]>('update:modelValue')!.at(-1)![0]
      expect(JSON.parse(corrected)[0][key]).toBe(999.99)
      expect(wrapper.emitted('problems-change')?.at(-1)).toEqual([[]])
      await wrapper.setProps({ modelValue: corrected })
      await input.setValue('')
      const cleared = wrapper.emitted<[string]>('update:modelValue')!.at(-1)![0]
      expect(JSON.parse(cleared)[0]).not.toHaveProperty(key)
    } finally {
      wrapper.unmount()
    }
  })

  it('整数默认值不取整，高级 JSON 替换后移除旧输入错误', async () => {
    const raw = '[{"key":"count","type":"integer","default":3}]'
    const wrapper = mount(WorkflowConfigFields, { props: { modelValue: raw } })
    try {
      const input = wrapper.get<HTMLInputElement>('input[data-config-number="0.default"]')
      await input.setValue('3.1')
      expect(wrapper.emitted('problems-change')?.at(-1)).toEqual([
        [expect.objectContaining({ message: expect.stringContaining('默认值必须为整数') })]
      ])
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()

      const corrected = '[{"key":"count","type":"integer","default":4}]'
      await wrapper.get('textarea[aria-label="安装参数声明 JSON"]').setValue(corrected)
      expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([corrected])
      await wrapper.setProps({ modelValue: corrected })
      expect(input.element.value).toBe('4')
      expect(wrapper.emitted('problems-change')?.at(-1)).toEqual([[]])
    } finally {
      wrapper.unmount()
    }
  })
})

describe('安装参数高级编辑', () => {
  it.each([
    ['[{"key":"threshold","type":"number","default":999.9999999999999999}]', '数值无法精确保存'],
    [
      String.raw`[{"key":"threshold","type":"number","default":999.99,"\u0064efault":1000}]`,
      '重复属性'
    ]
  ])('高级 JSON 无法原样保存时保留原文并隐藏字段表单 %#', (raw, message) => {
    const wrapper = mount(WorkflowConfigFields, { props: { modelValue: raw } })
    try {
      expect(wrapper.text()).toContain(message)
      expect(wrapper.find('.config-field').exists()).toBe(false)
      expect(
        wrapper.get<HTMLTextAreaElement>('textarea[aria-label="安装参数声明 JSON"]').element.value
      ).toBe(raw)
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it.each([{ values: 'one' }, { values: { label: 'one' } }, { values: ['one', 2] }])(
    '不支持的可选值形态 $values 保留原 JSON 并提供纠正入口',
    ({ values }) => {
      const raw = JSON.stringify([{ key: 'status', type: 'enum', enum_values: values }])
      const wrapper = mount(WorkflowConfigFields, { props: { modelValue: raw } })
      try {
        expect(wrapper.text()).toContain('安装参数格式不正确')
        expect(
          wrapper.get<HTMLTextAreaElement>('textarea[aria-label="安装参数声明 JSON"]').element.value
        ).toBe(raw)
        expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      } finally {
        wrapper.unmount()
      }
    }
  )

  it('纠正可选值后恢复表单，合法字符串数组保持原选项', async () => {
    const raw = JSON.stringify([{ key: 'status', type: 'enum', enum_values: 'one' }])
    const wrapper = mount(WorkflowConfigFields, { props: { modelValue: raw } })
    try {
      const corrected = JSON.stringify([
        { key: 'status', type: 'enum', enum_values: ['待处理', '已完成'] }
      ])
      await wrapper.setProps({ modelValue: corrected })
      expect(wrapper.text()).not.toContain('安装参数格式不正确')
      expect(
        wrapper
          .findAllComponents(ElInput)
          .some((input) => input.props('modelValue') === '待处理\n已完成')
      ).toBe(true)
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })
})
