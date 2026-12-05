<template>
  <section aria-label="安装参数声明">
    <h3>安装参数</h3>
    <p class="admin-field-help">
      设置安装时需要填写的参数、默认值和约束。节点可通过变量选择器引用
      config.参数名。切换参数类型会清空原默认值。
    </p>
    <ElAlert v-if="parseError" :title="parseError" type="error" :closable="false" />
    <template v-if="!parseError">
      <div v-for="(field, index) in fields" :key="index" class="config-field">
        <div class="admin-form-grid">
          <ElFormItem label="参数标识"
            ><ElInput
              :model-value="field.key"
              :disabled="readonly"
              @update:model-value="patch(index, 'key', $event)"
          /></ElFormItem>
          <ElFormItem label="展示名称"
            ><ElInput
              :model-value="field.label"
              :disabled="readonly"
              @update:model-value="patch(index, 'label', $event)"
          /></ElFormItem>
          <ElFormItem label="类型"
            ><ElSelect
              :model-value="field.type"
              :disabled="readonly"
              @update:model-value="changeType(index, $event)"
              ><ElOption v-for="type in types" :key="type" :label="type" :value="type" /></ElSelect
          ></ElFormItem>
          <ElFormItem label="必填"
            ><ElSwitch
              :model-value="field.required === true"
              :disabled="readonly"
              @update:model-value="patch(index, 'required', $event)"
          /></ElFormItem>
          <ElFormItem label="默认值" :error="numberEdits[index]?.default?.error">
            <ElSelect
              v-if="field.type === 'boolean'"
              :model-value="typeof field.default === 'boolean' ? field.default : undefined"
              clearable
              :disabled="readonly"
              @update:model-value="patch(index, 'default', $event === '' ? undefined : $event)"
              ><ElOption label="是" :value="true" /><ElOption label="否" :value="false"
            /></ElSelect>
            <ElInput
              v-else-if="field.type === 'integer' || field.type === 'number'"
              :model-value="numberText(index, 'default')"
              :disabled="readonly"
              inputmode="decimal"
              :data-config-number="`${index}.default`"
              @update:model-value="editNumber(index, 'default', $event)"
              @blur="finishNumber(index, 'default')"
            />
            <ElInput
              v-else
              :model-value="
                typeof field.default === 'string' || typeof field.default === 'number'
                  ? field.default
                  : ''
              "
              :disabled="readonly"
              @update:model-value="patch(index, 'default', $event)"
            />
          </ElFormItem>
          <ElFormItem v-if="field.type === 'enum'" label="可选值（每行一项）"
            ><ElInput
              :model-value="field.enum_values?.join('\n')"
              type="textarea"
              :disabled="readonly"
              @update:model-value="patch(index, 'enum_values', String($event).split('\n'))"
          /></ElFormItem>
          <template v-if="field.type === 'integer' || field.type === 'number'">
            <ElFormItem
              v-for="key in bounds"
              :key="key"
              :label="numberLabels[key]"
              :error="numberEdits[index]?.[key]?.error"
            >
              <ElInput
                :model-value="numberText(index, key)"
                :disabled="readonly"
                inputmode="decimal"
                :data-config-number="`${index}.${key}`"
                @update:model-value="editNumber(index, key, $event)"
                @blur="finishNumber(index, key)"
              />
            </ElFormItem>
          </template>
          <ElFormItem label="说明"
            ><ElInput
              :model-value="field.description"
              :disabled="readonly"
              @update:model-value="patch(index, 'description', $event)"
          /></ElFormItem>
        </div>
        <ElButton :disabled="readonly" type="danger" link @click="remove(index)"
          >删除参数 {{ field.key || index + 1 }}</ElButton
        >
      </div>
      <ElButton :disabled="readonly" @click="add">添加安装参数</ElButton>
    </template>
    <details>
      <summary>高级 JSON 编辑</summary>
      <ElInput
        :model-value="modelValue"
        type="textarea"
        :rows="8"
        :disabled="readonly"
        aria-label="安装参数声明 JSON"
        @update:model-value="replaceJson"
      />
    </details>
  </section>
</template>
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorkflowValidationProblem } from '../../api/workflowDrafts'
import { parseTestNumber } from '../../utils/testNumbers'
import { parseWorkflowConfigDeclaration, type WorkflowConfigField } from '../../utils/workflow'
const props = defineProps<{ modelValue: string; readonly?: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  'problems-change': [problems: WorkflowValidationProblem[]]
}>()
const types = ['string', 'textarea', 'boolean', 'integer', 'number', 'enum']
const bounds = ['min', 'max'] as const
const numberKeys = ['default', ...bounds] as const
type NumberKey = (typeof numberKeys)[number]
const numberLabels = { default: '默认值', min: '最小值', max: '最大值' }
const numberEdits = ref<Array<Partial<Record<NumberKey, { text: string; error?: string }>>>>([])
let writtenJson: string | undefined
watch(
  () => props.modelValue,
  (value) => {
    if (value !== writtenJson) numberEdits.value = []
    writtenJson = undefined
  }
)
const parsed = computed(() => {
  try {
    const data = parseWorkflowConfigDeclaration(props.modelValue)
    if (
      data.some((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return true
        const items = (value as Record<string, unknown>).enum_values
        return (
          items !== undefined &&
          (!Array.isArray(items) || items.some((item: unknown) => typeof item !== 'string'))
        )
      })
    )
      throw Error()
    return { fields: data as WorkflowConfigField[], error: '' }
  } catch (error) {
    return {
      fields: [],
      error:
        error instanceof Error && !(error instanceof SyntaxError) && error.message
          ? error.message
          : '安装参数格式不正确。请展开“高级 JSON 编辑”，将参数对象放在数组中；可选值须为字符串数组。'
    }
  }
})
const fields = computed(() => parsed.value.fields),
  parseError = computed(() => parsed.value.error)
watch(
  () =>
    numberEdits.value.flatMap((edits, index) =>
      numberKeys.flatMap((key): WorkflowValidationProblem[] => {
        const message = edits[key]?.error
        if (!message) return []
        const name = fields.value[index]?.label || fields.value[index]?.key || `第 ${index + 1} 项`
        return [
          {
            code: 'CONFIG_SCHEMA',
            severity: 'error',
            objectRef: 'meta',
            fieldPath: `config_schema[${index}].${key}`,
            message: `安装参数「${name}」的${message}`
          }
        ]
      })
    ),
  (problems) => emit('problems-change', problems),
  { flush: 'sync' }
)
function replaceJson(value: string) {
  numberEdits.value = []
  emit('update:modelValue', value)
}
function write(value: WorkflowConfigField[]) {
  writtenJson = JSON.stringify(value, null, 2)
  emit('update:modelValue', writtenJson)
}
function numberText(index: number, key: NumberKey) {
  const value = fields.value[index][key]
  return numberEdits.value[index]?.[key]?.text ?? String(value ?? '')
}
function editNumber(index: number, key: NumberKey, text: string) {
  const literal = text.trim()
  const label = numberLabels[key]
  numberEdits.value[index] ??= {}
  const edits = numberEdits.value[index]
  let number: number | undefined
  try {
    number = literal ? parseTestNumber(literal, label) : undefined
    if (
      key === 'default' &&
      fields.value[index].type === 'integer' &&
      number !== undefined &&
      !Number.isInteger(number)
    )
      throw Error(`${label}必须为整数`)
  } catch (error) {
    edits[key] = { text, error: (error as Error).message }
    return
  }
  edits[key] = { text }
  if (number !== fields.value[index][key]) patch(index, key, number)
}
function finishNumber(index: number, key: NumberKey) {
  const edits = numberEdits.value[index]
  if (edits && !edits[key]?.error) delete edits[key]
}
function patch(index: number, key: string, value: unknown) {
  const next = fields.value.map((field) => ({ ...field }))
  if (value === undefined || value === null) delete next[index][key]
  else next[index][key] = value
  write(next)
}
function changeType(index: number, type: WorkflowConfigField['type']) {
  const edits = numberEdits.value[index]
  if (edits) {
    delete edits.default
    if (type !== 'integer' && type !== 'number') delete numberEdits.value[index]
  }
  const next = fields.value.map((field) => ({ ...field }))
  next[index].type = type
  delete next[index].default
  write(next)
}
function add() {
  write([...fields.value, { key: '', label: '', type: 'string', required: false }])
}
function remove(index: number) {
  numberEdits.value.splice(index, 1)
  write(fields.value.filter((_, i) => i !== index))
}
</script>
<style scoped>
.config-field {
  padding: 12px 0;
  border-bottom: 1px solid var(--el-border-color);
}
details {
  margin-top: 16px;
}
summary {
  cursor: pointer;
}
</style>
