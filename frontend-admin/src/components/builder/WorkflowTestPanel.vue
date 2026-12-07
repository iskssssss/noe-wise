<script setup lang="ts">
import FeedbackNotice from '@skillforge/shared/feedback/FeedbackNotice.vue'
import { vDescribedBy } from '@skillforge/shared/directives/describedBy'
import { message } from '@skillforge/shared/feedback'
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId, watch } from 'vue'
import type { FormInstance } from 'element-plus'
import { guardFormEnter, useUnsavedChanges } from '@skillforge/shared/admin'
import { HttpClientError } from '@skillforge/shared/utils/http'
import CodeEditor from '@skillforge/shared/components/CodeEditor.vue'
import { formatJsonText } from '@skillforge/shared/components/jsonFormatting'
import MarkdownContent from '@skillforge/shared/components/MarkdownContent.vue'
import ToolInputForm from '../ToolInputForm.vue'
import { assertJsonValueIntegrity } from '../../utils/jsonValueIntegrity'
import { parseTestNumber } from '../../utils/testNumbers'
import {
  api,
  authSessionKey,
  type ChatHistoryResponse,
  type RuntimePendingInteraction
} from '../../api'
import type { TrajectoryDetail } from '@skillforge/shared/observation/types'
import BudgetTerminationNotice from '@skillforge/shared/observation/BudgetTerminationNotice.vue'
import {
  formatObservationCosts,
  observationCoverage,
  observationCostCoverage
} from '@skillforge/shared/observation/presentation'
import type { ChatHitlResponse } from '@skillforge/shared/types/chatCollaboration'
import type {
  WorkflowTestBudget,
  WorkflowTestOptions,
  WorkflowTestReceipt,
  WorkflowTestSource,
  WorkflowTestHistoryItem,
  WorkflowReplyReceipt
} from '../../api/workflowTests'
import { workflowConfigFields, workflowInstallationConfig } from '../../utils/workflow'
import {
  parseWorkflowTestRecovery,
  workflowTestRecoveryKey,
  type Recovery,
  type ReplyOperation
} from './workflowTestRecovery'

const props = defineProps<{
  modelValue: boolean
  workflowId: string
  draftRevision?: number
  dirty: boolean
  disabled?: boolean
  identityVersion?: number
  saveDraft?: () => Promise<number | undefined>
  publications: Array<{ id: string; label: string }>
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  save: []
  'refresh-draft': []
}>()
const rangeId = useId()
const open = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})
const sourceChoice = ref('draft'),
  options = ref<WorkflowTestOptions>(),
  receipt = ref<WorkflowTestReceipt>()
const loading = ref(false),
  busy = ref(false),
  sourceConflict = ref(false),
  error = ref(''),
  readError = ref('')
const userInput = ref(''),
  parameterDefaults = ref<Record<string, unknown>>({}),
  parameterOverrides = reactive<Record<string, unknown>>({}),
  parameterJson = ref('{}'),
  jsonMode = ref(false)
const userInputEdited = ref(false)
const parameterJsonEdited = ref(false)
const formRequiresJson = ref(false)
const testForm = ref<FormInstance>()
const inputError = ref<{ field: string; message: string }>()
const configOverrides = reactive<Record<string, unknown>>({}),
  selections = reactive<Record<string, string>>({})
const invalidatedSlots = reactive<Record<string, boolean>>({})
const budget = ref<WorkflowTestBudget>(),
  history = ref<ChatHistoryResponse>(),
  trace = ref<TrajectoryDetail>()
const replies = reactive<Record<string, string>>({}),
  replyUnknown = reactive<Record<string, boolean>>({})
const replyReceiptBusy = ref(false)
let replyReceiptOwner = 0
let replySubmitOwner = 0
const recovery = ref<Recovery>()
const recoveryStorageError = ref(false)
const testHistory = ref<WorkflowTestHistoryItem[]>([])
const historyOpen = ref(false),
  historyLoading = ref(false),
  historyLoaded = ref(false)
const historyBeforeId = ref<string | null>(null)
let historyReadVersion = 0
const choosingHistory = ref(false)
let disposed = false,
  epoch = 0,
  controller: AbortController | undefined,
  timer: ReturnType<typeof setTimeout> | undefined
let optionsRead: { key: string; epoch: number; promise: Promise<void> } | undefined
interface FormSnapshot {
  userInput: string
  parameters: Record<string, unknown> | string
  config: Record<string, unknown>
  selections: Record<string, string>
  budget?: WorkflowTestBudget
}
interface FormBaseline extends FormSnapshot {
  parameterOverrides?: Record<string, unknown>
}
const formDrafts = new Map<string, string>()
const formBaselines = new Map<string, FormBaseline>()
const dirtyCachedForms = new Set<string>()
let submittedForm: { requestId: string; key: string; snapshot: FormBaseline } | undefined
let currentForm = ''
let optionsKey = ''
const POLL_MS = 3000
const budgetFields: Array<{ key: keyof WorkflowTestBudget; label: string }> = [
  { key: 'maxBusinessModelCalls', label: '模型调用上限' },
  { key: 'maxToolCalls', label: '工具调用上限' },
  { key: 'maxKnowledgeCalls', label: '知识检索上限' },
  { key: 'maxTotalTokens', label: 'Token 总量上限' },
  { key: 'maxWallTimeSeconds', label: '总时长上限（秒）' }
]
const source = computed<WorkflowTestSource | undefined>(() =>
  sourceChoice.value === 'draft'
    ? props.draftRevision === undefined
      ? undefined
      : { kind: 'draft', draftRevision: props.draftRevision }
    : { kind: 'publication', definitionVersionId: sourceChoice.value }
)
const sourceKey = computed(() => JSON.stringify([props.workflowId, source.value]))
const sourceOptions = computed(() => [
  ...(props.draftRevision === undefined
    ? []
    : [{ value: 'draft', label: '已保存草稿 · 修订 ' + props.draftRevision }]),
  ...props.publications.map((item) => ({ value: item.id, label: item.label }))
])
const needsSave = computed(
  () => sourceChoice.value === 'draft' && (props.dirty || props.draftRevision === undefined)
)
const sourceLabel = computed(() => {
  const value = receipt.value?.source ?? options.value?.source
  return value
    ? value.kind === 'draft'
      ? `已保存草稿 · 修订 ${value.draftRevision}`
      : `发布版本 ${value.definitionVersionId}`
    : '请选择已保存的测试目标'
})
const closed = computed(() => receipt.value?.closeStatus === 'closed')
const runFinished = computed(() =>
  ['completed', 'failed', 'cancelled', 'terminated'].includes(receipt.value?.runStatus ?? '')
)
const testMessages = computed(() =>
  (history.value?.messages ?? []).map((item) => {
    if (item.role !== 'assistant')
      return { item, output: undefined, messages: undefined, empty: false }
    try {
      const output: unknown = JSON.parse(item.content)
      if (!output || typeof output !== 'object' || Array.isArray(output))
        return { item, output: undefined, messages: undefined, empty: false }
      const messages = (output as Record<string, unknown>).messages
      return {
        item,
        output: formatJsonText(item.content) ?? item.content,
        empty: Object.keys(output).length === 0,
        messages:
          Array.isArray(messages) &&
          messages.every(
            (message) =>
              message && message.role === 'assistant' && typeof message.content === 'string'
          )
            ? messages.map((message) => {
                const card = message.card
                return {
                  content: String(message.content),
                  card:
                    card?.type === 'info'
                      ? {
                          title: typeof card.title === 'string' ? card.title : '',
                          body: typeof card.body === 'string' ? card.body : '',
                          fields: Array.isArray(card.fields)
                            ? card.fields
                                .filter((field: unknown) => field && typeof field === 'object')
                                .map((field: Record<string, unknown>) => ({
                                  label: String(field.label ?? field.key ?? ''),
                                  value:
                                    typeof field.value === 'object'
                                      ? JSON.stringify(field.value)
                                      : String(field.value ?? ''),
                                  description:
                                    typeof field.description === 'string' ? field.description : ''
                                }))
                            : [],
                          links: Array.isArray(card.actions)
                            ? card.actions
                                .filter(
                                  (action: Record<string, unknown> | null) =>
                                    action?.type === 'link' &&
                                    typeof action.url === 'string' &&
                                    /^https?:\/\//i.test(action.url) &&
                                    typeof action.label === 'string'
                                )
                                .map((action: { label: string; url: string }) => ({
                                  label: action.label,
                                  url: action.url
                                }))
                            : []
                        }
                      : undefined
                }
              })
            : undefined
      }
    } catch {
      return { item, output: undefined, messages: undefined, empty: false }
    }
  })
)
const savingAndTesting = ref(false)
const locked = computed(
  () =>
    busy.value ||
    savingAndTesting.value ||
    !!recovery.value ||
    recoveryStorageError.value ||
    !!props.disabled
)
const statusLabels: Record<string, string> = {
  preparing: '准备中',
  ready: '资源已创建',
  running: '运行中',
  waiting: '等待回复',
  uncertain: '结果待核实',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  terminated: '已终止',
  cancelling: '正在关闭',
  closed: '已关闭'
}
const configFields = computed(() =>
  options.value ? workflowConfigFields(JSON.stringify(options.value.configSchema ?? [])) : []
)
const config = computed(() =>
  Object.fromEntries(
    configFields.value.map(({ key, default: defaultValue }) => {
      const override = configOverrides[key]
      return [key, Object.hasOwn(configOverrides, key) ? override : defaultValue]
    })
  )
)
interface InputField {
  key: string
  label: string
  type: string
  required: boolean
  choices?: Array<string | number | boolean>
  minimum?: number
  maximum?: number
}
const inputFields = computed<InputField[] | undefined>(() => {
  const schema = options.value?.inputSchema
  if (
    !schema ||
    schema.type !== 'object' ||
    schema.$ref ||
    schema.anyOf ||
    schema.oneOf ||
    schema.allOf
  )
    return undefined
  const fields = schema.properties
  if (fields !== undefined && (!fields || typeof fields !== 'object' || Array.isArray(fields)))
    return undefined
  const result: InputField[] = []
  for (const [key, raw] of Object.entries(fields ?? {})) {
    if (key === 'user_input') continue
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const field = raw as Record<string, unknown>
    if (
      !['string', 'boolean', 'number', 'integer'].includes(String(field.type)) ||
      field.$ref ||
      field.anyOf ||
      field.oneOf
    )
      return undefined
    const choices = Array.isArray(field.enum) ? field.enum : undefined
    if (choices?.some((value) => !['string', 'number', 'boolean'].includes(typeof value)))
      return undefined
    result.push({
      key,
      label: typeof field.title === 'string' ? field.title : key,
      type: String(field.type),
      required: Array.isArray(schema.required) && schema.required.includes(key),
      choices: choices as InputField['choices'],
      minimum: typeof field.minimum === 'number' ? field.minimum : undefined,
      maximum: typeof field.maximum === 'number' ? field.maximum : undefined
    })
  }
  return result
})
const useJson = computed(
  () => jsonMode.value || (options.value ? inputFields.value === undefined : formRequiresJson.value)
)
function inputDefaults(schema: WorkflowTestOptions['inputSchema']) {
  return Object.fromEntries(
    Object.entries(schema.properties ?? {}).flatMap(([key, field]) =>
      key !== 'user_input' && field && typeof field === 'object' && 'default' in field
        ? [[key, field.default]]
        : []
    )
  )
}
function resolveParameters(overrides: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries({ ...parameterDefaults.value, ...overrides }).filter(
      ([, value]) => value !== undefined
    )
  )
}
const parameters = computed(() => resolveParameters(parameterOverrides))
const pending = computed(() =>
  (history.value?.pending_interactions ?? []).filter(
    (item): item is RuntimePendingInteraction => item.interaction_type !== 'plan_review'
  )
)
const costSummary = computed(() => {
  return formatObservationCosts(trace.value?.usage_summary.amount_by_currency)
})
const costCoverage = computed(() =>
  observationCostCoverage(trace.value?.usage_summary.cost_coverage)
)
const initialUnknown = computed(() =>
  ['sending', 'unknown'].includes(recovery.value?.initial ?? '')
)
const canStartExisting = computed(
  () =>
    receipt.value?.status === 'ready' &&
    recovery.value?.initial === 'not_sent' &&
    !recovery.value.closing &&
    receipt.value.closeStatus === 'open'
)
function storageKey() {
  return workflowTestRecoveryKey(localStorage.getItem(authSessionKey), props.workflowId)
}
function sameIdentity(identity: number | undefined, authSession: string | null, workflow: string) {
  if (disposed || props.identityVersion !== identity || props.workflowId !== workflow) return false
  try {
    return localStorage.getItem(authSessionKey) === authSession
  } catch {
    return false
  }
}
function persist(value: Recovery | undefined) {
  if (value) sessionStorage.setItem(storageKey(), JSON.stringify(value))
  else sessionStorage.removeItem(storageKey())
  recovery.value = value
}
function restoreRecovery() {
  const text = sessionStorage.getItem(storageKey())
  if (!text) return
  const candidate = parseWorkflowTestRecovery(text)
  recovery.value = candidate
  for (const key of candidate.replyAttempts ?? []) replyUnknown[key] = true
  for (const operation of candidate.replyOperations ?? []) replyUnknown[operation.waitKey] = true
}
function errorText(reason: unknown, fallback: string) {
  if (reason instanceof HttpClientError) {
    reason.claimFeedback()
    if (reason.code === 'workflow_test_source_conflict')
      return '源草稿已更新，请读取最新草稿后再测试。测试消息与参数会保留。'
    return reason.message
  }
  return reason instanceof Error &&
    !(reason instanceof TypeError) &&
    !(reason instanceof SyntaxError)
    ? reason.message
    : fallback
}
function definiteCreateRejection(reason: unknown) {
  return (
    reason instanceof HttpClientError &&
    [
      'workflow_test_budget_invalid',
      'workflow_test_source_invalid',
      'workflow_test_source_conflict',
      'workflow_test_source_archived',
      'workflow_test_binding_rejected',
      'workflow_test_binding_drift',
      'workflow_test_input_invalid',
      'workflow_test_node_unsupported',
      'workflow_test_definition_invalid',
      'workflow_test_source_not_invocable'
    ].includes(reason.code ?? '')
  )
}
function claim(reason: unknown) {
  if (reason instanceof HttpClientError) reason.claimFeedback()
}
function ownedRead<T>(promise: Promise<T>): Promise<T> {
  return promise.catch((reason: unknown) => {
    claim(reason)
    throw reason
  })
}
function stopReads() {
  epoch++
  optionsRead = undefined
  controller?.abort()
  if (timer) clearTimeout(timer)
  timer = undefined
}
function candidateKey(
  candidate: WorkflowTestOptions['capabilitySlots'][number]['candidates'][number]
) {
  return JSON.stringify([
    candidate.capability,
    candidate.toolDeploymentId,
    candidate.toolDeploymentRevision,
    candidate.knowledgeRevision
  ])
}
function matchesSource(value: WorkflowTestOptions['source'], target: WorkflowTestSource) {
  return (
    value.workflowId === props.workflowId &&
    value.kind === target.kind &&
    (target.kind === 'draft'
      ? value.draftRevision === target.draftRevision && value.definitionVersionId === null
      : value.definitionVersionId === target.definitionVersionId && value.draftRevision === null)
  )
}
/** 比较实际提交内容，JSON 的缩进、键顺序和编辑追踪位不属于用户修改。 */
function formFingerprint(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.entries(entry).sort(([left], [right]) => left.localeCompare(right))
        )
      : entry
  )
}
function snapshotForm(values = parameters.value): FormSnapshot {
  let inputs: Record<string, unknown> | string = values
  if (useJson.value && parameterJsonEdited.value) {
    try {
      inputs = objectInput(parameterJson.value)
    } catch {
      // 尚未修好的 JSON 原文也需要离页保护，但不在读取 dirty 时触发反馈。
      inputs = parameterJson.value
    }
  }
  return JSON.parse(
    JSON.stringify({
      userInput: userInput.value,
      parameters: inputs,
      config: configOverrides,
      selections,
      budget: budget.value
    })
  ) as FormSnapshot
}
function captureFormBaseline(): FormBaseline {
  return {
    ...snapshotForm(),
    parameterOverrides:
      useJson.value && parameterJsonEdited.value ? undefined : { ...parameterOverrides }
  }
}
function currentFormDirty() {
  const baseline = formBaselines.get(currentForm)
  if (!baseline) return false
  const { parameterOverrides: savedOverrides, ...saved } = baseline
  if (savedOverrides) saved.parameters = resolveParameters(savedOverrides)
  const fingerprint = (snapshot: FormSnapshot) =>
    formFingerprint({
      ...snapshot,
      config: options.value
        ? Object.fromEntries(
            configFields.value.map(({ key, default: defaultValue }) => [
              key,
              (Object.hasOwn(snapshot.config, key) ? snapshot.config[key] : undefined) ??
                defaultValue
            ])
          )
        : snapshot.config
    })
  return fingerprint(snapshotForm()) !== fingerprint(saved)
}
function formDirty() {
  return currentFormDirty() || [...dirtyCachedForms].some((key) => key !== currentForm)
}
function activateForm() {
  const key = JSON.stringify([props.workflowId, sourceChoice.value])
  if (key === currentForm) return
  if (currentForm) {
    if (currentFormDirty()) dirtyCachedForms.add(currentForm)
    else dirtyCachedForms.delete(currentForm)
    formDrafts.set(
      currentForm,
      JSON.stringify({
        userInput: userInput.value,
        edited: userInputEdited.value,
        parameterDefaults: parameterDefaults.value,
        parameterOverrides,
        unsetParameters: Object.keys(parameterOverrides).filter(
          (key) => parameterOverrides[key] === undefined
        ),
        parameterJson: parameterJson.value,
        parameterJsonEdited: parameterJsonEdited.value,
        config: configOverrides,
        selections,
        invalidatedSlots,
        budget: budget.value,
        jsonMode: jsonMode.value,
        requiresJson: formRequiresJson.value
      })
    )
  }
  currentForm = key
  for (const map of [parameterOverrides, configOverrides, selections, invalidatedSlots])
    Object.keys(map).forEach((key) => delete map[key])
  const value = formDrafts.get(key)
  const draft = value
    ? (JSON.parse(value) as {
        userInput: string
        edited: boolean
        parameterDefaults: Record<string, unknown>
        parameterOverrides: Record<string, unknown>
        unsetParameters: string[]
        parameterJson: string
        parameterJsonEdited: boolean
        config: Record<string, unknown>
        selections: Record<string, string>
        invalidatedSlots?: Record<string, boolean>
        budget?: WorkflowTestBudget
        jsonMode: boolean
        requiresJson: boolean
      })
    : undefined
  userInput.value = draft?.userInput ?? ''
  userInputEdited.value = draft?.edited ?? false
  parameterDefaults.value = draft?.parameterDefaults ?? {}
  Object.assign(parameterOverrides, draft?.parameterOverrides)
  for (const key of draft?.unsetParameters ?? []) parameterOverrides[key] = undefined
  Object.assign(configOverrides, draft?.config)
  Object.assign(selections, draft?.selections)
  Object.assign(invalidatedSlots, draft?.invalidatedSlots)
  parameterJson.value = draft?.parameterJson ?? '{}'
  parameterJsonEdited.value = draft?.parameterJsonEdited ?? false
  budget.value = draft?.budget
  jsonMode.value = draft?.jsonMode ?? false
  formRequiresJson.value = draft?.requiresJson ?? false
  options.value = undefined
}
function setUserInput(value: string) {
  userInput.value = value
  userInputEdited.value = true
}
function setParameterJson(value: string) {
  parameterJson.value = value
  parameterJsonEdited.value = true
}
function selectValue(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : undefined
}
function textValue(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? value : ''
}
function formParameters(preview = false) {
  const result = { ...parameters.value }
  for (const field of inputFields.value ?? []) {
    const raw = result[field.key]
    if (field.choices || !['number', 'integer'].includes(field.type) || typeof raw !== 'string')
      continue
    const literal = raw.trim()
    if (!literal) {
      delete result[field.key]
      continue
    }
    const target = 'parameter:' + field.key
    try {
      const number = parseTestNumber(literal, field.label)
      if (field.type === 'integer' && !Number.isInteger(number))
        throw Error(`${field.label}必须是整数`)
      result[field.key] = number
    } catch (reason) {
      if (!preview) return rejectInput(target, errorText(reason, '无法读取测试参数'))
    }
  }
  return result
}
function objectInput(text: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw Error('测试参数格式不正确，请填写完整的 JSON 对象')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('测试参数必须为 JSON 对象')
  assertJsonValueIntegrity(text, {
    duplicateKey: '同一 JSON 对象中存在重复参数名，请保留一个值',
    numericPrecision: '测试参数包含无法精确提交的数值，请检查数值范围'
  })
  return value as Record<string, unknown>
}
function toggleJson(value: boolean) {
  if (value) {
    const parsed = formParameters()
    if (!parsed) return
    parameterJson.value = JSON.stringify(parsed, null, 2)
  } else {
    try {
      const parsed = objectInput(parameterJson.value)
      for (const [key, entry] of Object.entries(parsed)) {
        const field = inputFields.value?.find((item) => item.key === key)
        if (
          !field ||
          typeof entry !== (field.type === 'integer' ? 'number' : field.type) ||
          (field.type === 'integer' && !Number.isInteger(entry)) ||
          (field.choices && !field.choices.includes(entry as string | number | boolean))
        )
          throw Error(`参数“${field?.label ?? key}”无法在表单中表示，请在 JSON 中调整后再切换`)
      }
      if (parameterJsonEdited.value) {
        // 将明确删除的字段也记为覆盖，选项刷新时不能补回其默认值。
        for (const key of Object.keys(parameters.value))
          if (!Object.hasOwn(parsed, key)) parameterOverrides[key] = undefined
        Object.assign(parameterOverrides, parsed)
        parameterJsonEdited.value = false
      }
    } catch (reason) {
      rejectInput('json', errorText(reason, '无法读取测试参数'))
      return
    }
  }
  error.value = ''
  jsonMode.value = value
}
watch(
  [
    userInput,
    parameters,
    configOverrides,
    parameterJson,
    useJson,
    sourceKey,
    () => props.modelValue,
    () => props.identityVersion
  ],
  () => {
    inputError.value = undefined
  },
  { deep: true, flush: 'sync' }
)
function rejectInput(field: string, message: string) {
  inputError.value = { field, message }
  void nextTick(() => {
    const item = testForm.value?.$el.querySelector(
      '[data-test-input-error="true"]'
    ) as HTMLElement | null
    item?.scrollIntoView({ block: 'center' })
    item
      ?.querySelector<HTMLElement>('input, textarea, [role="textbox"]')
      ?.focus({ preventScroll: true })
  })
  return undefined
}
function loadOptions() {
  const promise = readOptions()
  optionsRead = { key: sourceKey.value, epoch, promise }
  return promise
}
async function readOptions() {
  if (!props.modelValue || recovery.value || !props.workflowId || !source.value) return
  stopReads()
  const version = epoch,
    workflow = props.workflowId,
    target = source.value
  controller = new AbortController()
  loading.value = true
  sourceConflict.value = false
  error.value = ''
  try {
    const value = await api.workflowTests.options(workflow, target, {
      signal: controller.signal,
      silent: true
    })
    if (disposed || version !== epoch || workflow !== props.workflowId) return
    if (!matchesSource(value.source, target))
      throw Error('测试选项与所选版本不一致，请重新读取测试选项')
    options.value = value
    parameterDefaults.value = inputDefaults(value.inputSchema)
    formRequiresJson.value = inputFields.value === undefined
    optionsKey = sourceKey.value
    const baseline = formBaselines.get(currentForm)
    if (!budget.value) {
      budget.value = { ...value.budget.recommended }
      if (baseline) baseline.budget = { ...value.budget.recommended }
    }
    const configKeys = new Set(configFields.value.map((field) => field.key))
    for (const key of Object.keys(configOverrides))
      if (!configKeys.has(key)) {
        delete configOverrides[key]
        if (baseline) delete baseline.config[key]
      }
    const message = (value.inputSchema.properties as Record<string, unknown> | undefined)
      ?.user_input
    if (!userInputEdited.value) {
      const defaultMessage =
        message &&
        typeof message === 'object' &&
        'default' in message &&
        typeof message.default === 'string'
          ? message.default
          : ''
      userInput.value = defaultMessage
      if (baseline) baseline.userInput = defaultMessage
    }
    if (useJson.value && !parameterJsonEdited.value)
      parameterJson.value = JSON.stringify(formParameters(true), null, 2)
    for (const slot of value.capabilitySlots) {
      const hadSelection = !!selections[slot.slot]
      if (
        selections[slot.slot] &&
        !slot.candidates.some((candidate) => candidateKey(candidate) === selections[slot.slot])
      ) {
        delete selections[slot.slot]
        invalidatedSlots[slot.slot] = true
        if (baseline) delete baseline.selections[slot.slot]
      }
      if (
        !hadSelection &&
        !invalidatedSlots[slot.slot] &&
        slot.required &&
        slot.candidates.length === 1
      ) {
        selections[slot.slot] = candidateKey(slot.candidates[0]!)
        if (baseline) baseline.selections[slot.slot] = selections[slot.slot]!
      }
    }
    // 默认值和候选自动选择完成后才建立基线；重读只同步上面的自动变化。
    if (!baseline) formBaselines.set(currentForm, captureFormBaseline())
  } catch (reason) {
    claim(reason)
    if (!disposed && version === epoch) {
      options.value = undefined
      sourceConflict.value =
        reason instanceof HttpClientError && reason.code === 'workflow_test_source_conflict'
      error.value = errorText(reason, '无法读取测试选项，请重试')
    }
  } finally {
    if (!disposed && version === epoch) loading.value = false
  }
}
function applyReceipt(value: WorkflowTestReceipt) {
  if (
    !recovery.value ||
    value.requestId !== recovery.value.requestId ||
    value.source.workflowId !== props.workflowId ||
    (recovery.value.testSessionId && value.testSessionId !== recovery.value.testSessionId)
  )
    throw Error('测试回执身份不匹配，请保留原请求并重新查询')
  if (receipt.value?.closeStatus === 'closed' && value.closeStatus !== 'closed') return
  receipt.value = value
  if (submittedForm?.requestId === value.requestId) {
    formBaselines.set(submittedForm.key, submittedForm.snapshot)
    dirtyCachedForms.delete(submittedForm.key)
    submittedForm = undefined
  }
  persist({
    ...recovery.value,
    testSessionId: value.testSessionId,
    initial: value.runId ? 'submitted' : recovery.value.initial,
    closing: recovery.value.closing || value.closeStatus !== 'open'
  })
}
function mergeMessages(
  earlier: ChatHistoryResponse['messages'],
  later: ChatHistoryResponse['messages']
) {
  return [
    ...new Map([...earlier, ...later].map((message) => [message.message_id, message])).values()
  ]
}
function scheduleRefresh() {
  if (timer) clearTimeout(timer)
  timer = undefined
  if (
    props.modelValue &&
    recovery.value &&
    !closed.value &&
    (recovery.value.closing || !runFinished.value)
  )
    timer = setTimeout(() => void refresh(), POLL_MS)
}
async function refresh() {
  if (!props.modelValue || !recovery.value || loading.value) return
  const version = epoch,
    request = recovery.value.requestId
  loading.value = true
  readError.value = ''
  controller = new AbortController()
  try {
    const value = recovery.value.testSessionId
      ? await api.workflowTests.get(recovery.value.testSessionId, {
          signal: controller.signal,
          silent: true
        })
      : await api.workflowTests.byRequest(request, { signal: controller.signal, silent: true })
    if (disposed || version !== epoch || request !== recovery.value?.requestId) return
    applyReceipt(value)
    await checkPendingReplies()
    if (disposed || version !== epoch || request !== recovery.value?.requestId) return
    const results = await Promise.allSettled([
      ownedRead(api.chat.history(value.sessionId)),
      value.runId
        ? ownedRead(
            api.trajectories.detail(
              { session_id: value.sessionId, root_input_id: value.initialInputId },
              { signal: controller.signal, silent: true }
            )
          )
        : Promise.resolve(undefined)
    ])
    if (disposed || version !== epoch || request !== recovery.value?.requestId) return
    const messages = results[0],
      details = results[1]
    if (messages.status === 'fulfilled' && messages.value.session_id === value.sessionId) {
      const previous = history.value?.session_id === value.sessionId ? history.value : undefined
      const overlaps = previous?.messages.some((old) =>
        messages.value.messages.some((latest) => latest.message_id === old.message_id)
      )
      if (previous && messages.value.messages.length && !overlaps) {
        history.value = messages.value
        if (previous.messages.length) message.info('已更新为最新消息。')
      } else
        history.value = {
          ...messages.value,
          messages: mergeMessages(previous?.messages ?? [], messages.value.messages),
          has_more: previous?.has_more ?? messages.value.has_more,
          next_before_message_id: previous
            ? previous.next_before_message_id
            : messages.value.next_before_message_id
        }
    } else if (messages.status === 'rejected')
      readError.value = errorText(messages.reason, '无法读取测试消息，请重新查询')
    if (
      details.status === 'fulfilled' &&
      (!details.value || details.value.summary.session_id === value.sessionId)
    )
      trace.value = details.value
    else if (details.status === 'rejected')
      readError.value = errorText(details.reason, '无法读取测试用量，请重新查询')
  } catch (reason) {
    claim(reason)
    if (!disposed && version === epoch)
      readError.value =
        reason instanceof HttpClientError && reason.status === 404
          ? '暂未查询到原请求的测试资源，结果仍未确认。请继续按原请求查询，不要重复创建。'
          : errorText(reason, '查询未完成，请继续查询原测试')
    if (reason instanceof HttpClientError) reason.claimFeedback()
  } finally {
    if (!disposed && version === epoch) {
      loading.value = false
      scheduleRefresh()
    }
  }
}
async function olderMessages() {
  const previous = history.value
  if (
    !props.modelValue ||
    !recovery.value ||
    loading.value ||
    busy.value ||
    !previous?.has_more ||
    !previous.next_before_message_id
  )
    return
  const version = epoch,
    request = recovery.value.requestId,
    session = previous.session_id
  loading.value = true
  readError.value = ''
  try {
    const page = await ownedRead(api.chat.history(session, previous.next_before_message_id))
    if (disposed || version !== epoch || request !== recovery.value?.requestId) return
    if (page.session_id !== session) throw Error('较早测试消息与当前会话不一致，请重新读取')
    history.value = {
      ...previous,
      messages: mergeMessages(page.messages, previous.messages),
      has_more: page.has_more,
      next_before_message_id: page.next_before_message_id
    }
  } catch (reason) {
    claim(reason)
    if (!disposed && version === epoch)
      readError.value = errorText(reason, '无法读取较早测试消息，请再次点击“加载较早测试消息”')
  } finally {
    if (!disposed && version === epoch) {
      loading.value = false
      scheduleRefresh()
    }
  }
}
async function startInitial() {
  const value = receipt.value
  if (!value || !canStartExisting.value || busy.value || props.disabled) return
  const identity = props.identityVersion,
    workflow = props.workflowId
  let authSession: string | null
  try {
    authSession = localStorage.getItem(authSessionKey)
  } catch {
    error.value = '无法读取登录状态，请恢复浏览器存储后核对原测试。'
    return
  }
  const current = () => sameIdentity(identity, authSession, workflow)
  busy.value = true
  error.value = ''
  try {
    persist({ ...recovery.value!, initial: 'sending' })
  } catch {
    busy.value = false
    error.value = '无法保存初始输入记录，请恢复浏览器存储后核对原测试。'
    return
  }
  try {
    await api.chat.submit({
      session_id: value.sessionId,
      agent_id: value.agentId,
      content: [{ type: 'text', text: value.initialMessage }],
      client_message_id: value.initialInputId,
      context: { end_user_id: value.endUserId },
      references: []
    })
    if (current() && receipt.value?.testSessionId === value.testSessionId) {
      try {
        persist({ ...recovery.value!, initial: 'submitted' })
      } catch {
        error.value = '初始输入已受理，但本地记录未更新，请恢复浏览器存储后核对原测试。'
      }
    }
  } catch (reason) {
    if (current()) {
      try {
        persist({ ...recovery.value!, initial: 'unknown' })
      } catch {
        error.value = '无法更新初始输入记录，请恢复浏览器存储后核对原测试。'
      }
      if (!error.value)
        error.value = errorText(reason, '初始输入的受理结果尚未确认，请查询原测试状态')
    }
  } finally {
    busy.value = false
    if (current() && props.modelValue) void refresh()
  }
}
function buildTestInput() {
  inputError.value = undefined
  if (!options.value || !source.value || !budget.value) throw Error('测试选项尚未就绪')
  let parametersValue: Record<string, unknown> | undefined
  try {
    parametersValue =
      useJson.value && parameterJsonEdited.value
        ? objectInput(parameterJson.value)
        : formParameters()
  } catch (reason) {
    return rejectInput('json', errorText(reason, '无法读取测试参数'))
  }
  if (!parametersValue) return
  if (Object.hasOwn(parametersValue, 'user_input')) {
    const message = parametersValue.user_input
    if (typeof message !== 'string')
      return rejectInput('json', 'JSON 中的测试消息必须为文本，请在上方“测试消息”中填写')
    if (userInputEdited.value && userInput.value !== message)
      return rejectInput(
        'json',
        'JSON 中的测试消息与上方内容不同，请统一在“测试消息”中填写，并从 JSON 参数中移除重复消息'
      )
    userInput.value = message
    userInputEdited.value = true
    delete parametersValue.user_input
    parameterJson.value = JSON.stringify(parametersValue, null, 2)
  }
  if (!userInput.value.trim()) return rejectInput('message', '请填写测试消息')
  if (optionsKey !== sourceKey.value) throw Error('测试目标已变化，请重新读取测试选项')
  for (const field of inputFields.value ?? []) {
    const value = parametersValue[field.key]
    const target = useJson.value ? 'json' : 'parameter:' + field.key
    if (
      field.required &&
      (value === undefined || value === null || (!useJson.value && value === ''))
    )
      return rejectInput(target, '请填写测试参数：' + field.label)
    if (typeof value === 'number') {
      if (field.minimum !== undefined && value < field.minimum)
        return rejectInput(target, `${field.label}不能小于 ${field.minimum}`)
      if (field.maximum !== undefined && value > field.maximum)
        return rejectInput(target, `${field.label}不能大于 ${field.maximum}`)
    }
  }
  for (const field of budgetFields)
    if (
      !Number.isSafeInteger(budget.value[field.key]) ||
      budget.value[field.key] < 1 ||
      budget.value[field.key] > options.value.budget.maximum[field.key]
    )
      throw Error(field.label + ' 必须在服务端允许的范围内')
  const capabilities = options.value.capabilitySlots.flatMap((slot) => {
    const selection = selections[slot.slot]
    if (selection === undefined || selection === '') {
      if (slot.required) throw Error('请选择测试能力：' + slot.slot)
      return []
    }
    const candidate = slot.candidates.find((candidate) => candidateKey(candidate) === selection)
    if (!candidate) throw Error('测试候选已变化，请重新选择：' + slot.slot)
    return [
      {
        slot: slot.slot,
        capability: { ...candidate.capability },
        ...(candidate.toolDeploymentId !== null
          ? { tool_deployment_id: candidate.toolDeploymentId }
          : {}),
        ...(candidate.toolDeploymentRevision !== null
          ? { tool_deployment_revision: candidate.toolDeploymentRevision }
          : {}),
        ...(candidate.knowledgeRevision !== null
          ? { knowledge_revision: candidate.knowledgeRevision }
          : {})
      }
    ]
  })
  let installationConfig: Record<string, unknown>
  try {
    installationConfig = workflowInstallationConfig(configFields.value, config.value, {
      fromForm: true
    })
  } catch (reason) {
    return rejectInput('config', errorText(reason, '无法读取测试安装参数'))
  }
  const input = {
    requestId: crypto.randomUUID(),
    workflowId: props.workflowId,
    source: source.value,
    config: installationConfig,
    bindings: { capabilities, workflows: [], agents: [] },
    userInput: userInput.value,
    parameters: parametersValue,
    budget: { ...budget.value }
  }
  return { input, expectedHash: options.value.source.hash }
}
let saveIntentEpoch = 0
watch(
  [() => props.modelValue, () => props.workflowId, () => props.identityVersion, sourceChoice],
  () => {
    saveIntentEpoch++
  },
  { flush: 'sync' }
)
async function saveAndTest() {
  if (
    !props.saveDraft ||
    !props.modelValue ||
    !needsSave.value ||
    !options.value ||
    source.value?.kind !== 'draft' ||
    props.disabled ||
    busy.value ||
    loading.value ||
    savingAndTesting.value ||
    recoveryStorageError.value ||
    recovery.value
  )
    return
  error.value = ''
  const intent = ++saveIntentEpoch,
    workflow = props.workflowId,
    identity = props.identityVersion
  let authSession: string | null = null,
    authCaptured = false
  const baseCurrent = () =>
    !disposed &&
    intent === saveIntentEpoch &&
    props.modelValue &&
    props.workflowId === workflow &&
    props.identityVersion === identity &&
    sourceChoice.value === 'draft' &&
    !recovery.value &&
    !recoveryStorageError.value
  const current = () => {
    if (!baseCurrent() || !authCaptured) return false
    try {
      return localStorage.getItem(authSessionKey) === authSession
    } catch {
      return false
    }
  }
  try {
    authSession = localStorage.getItem(authSessionKey)
    authCaptured = true
    if (!buildTestInput()) return
    const previousSourceKey = sourceKey.value,
      editedForm = formFingerprint(snapshotForm(parameterOverrides)),
      form = formFingerprint(snapshotForm()),
      { source: _source, ...originalOptions } = options.value,
      originalOptionsFingerprint = formFingerprint(originalOptions)
    savingAndTesting.value = true
    const revision = await props.saveDraft()
    await nextTick()
    if (!current()) return
    if (
      revision === undefined ||
      props.disabled ||
      needsSave.value ||
      source.value?.kind !== 'draft' ||
      source.value.draftRevision !== revision
    ) {
      error.value = '草稿保存尚未确认，测试未启动；请核对草稿状态。'
      return
    }
    if (formFingerprint(snapshotForm(parameterOverrides)) !== editedForm) {
      error.value = '测试输入已变化，请核对后再次启动测试。'
      return
    }
    await (sourceKey.value !== previousSourceKey &&
    optionsRead?.key === sourceKey.value &&
    optionsRead.epoch === epoch
      ? optionsRead.promise
      : loadOptions())
    if (
      !current() ||
      props.disabled ||
      !options.value ||
      optionsKey !== sourceKey.value ||
      source.value?.kind !== 'draft' ||
      source.value.draftRevision !== revision
    )
      return
    const { source: _savedSource, ...savedOptions } = options.value
    if (
      formFingerprint(savedOptions) !== originalOptionsFingerprint ||
      formFingerprint(snapshotForm()) !== form
    ) {
      error.value = '保存后的测试选项已变化，请核对后再次启动测试。'
      return
    }
    savingAndTesting.value = false
    await createAndTest()
  } catch (reason) {
    if ((!authCaptured && baseCurrent()) || current())
      error.value = errorText(reason, '保存并测试未完成，请核对当前状态')
  } finally {
    savingAndTesting.value = false
  }
}
async function createAndTest() {
  if (
    !options.value ||
    !source.value ||
    !budget.value ||
    needsSave.value ||
    props.disabled ||
    busy.value ||
    loading.value ||
    recoveryStorageError.value ||
    recovery.value
  )
    return
  error.value = ''
  const identity = props.identityVersion,
    intent = saveIntentEpoch,
    workflow = props.workflowId
  let authSession: string | null
  try {
    authSession = localStorage.getItem(authSessionKey)
  } catch {
    error.value = '无法读取登录状态，请恢复浏览器存储后重试。'
    return
  }
  const current = () =>
    !disposed &&
    props.modelValue &&
    intent === saveIntentEpoch &&
    sameIdentity(identity, authSession, workflow)
  try {
    const prepared = buildTestInput()
    if (!prepared) return
    const { input, expectedHash } = prepared
    submittedForm = {
      requestId: input.requestId,
      key: currentForm,
      snapshot: captureFormBaseline()
    }
    try {
      persist({ requestId: input.requestId, initial: 'not_sent', closing: false })
    } catch {
      submittedForm = undefined
      throw Error('无法保存原测试请求，未发送；请恢复浏览器存储。')
    }
    busy.value = true
    const value = await api.workflowTests.create(input, { silent: true })
    if (!current()) return
    if (!matchesSource(value.source, input.source) || value.source.hash !== expectedHash)
      throw Error('测试回执目标与所选版本不一致，请查询原请求，勿重复创建')
    applyReceipt(value)
    busy.value = false
    await startInitial()
  } catch (reason) {
    if (!current()) return
    if (definiteCreateRejection(reason) && !receipt.value) {
      try {
        persist(undefined)
      } catch {
        error.value = '测试创建已明确拒绝，但无法清除本地记录，请恢复浏览器存储后核对。'
        return
      }
      if (reason instanceof HttpClientError && reason.code === 'workflow_test_source_conflict') {
        sourceConflict.value = true
        options.value = undefined
      }
      if (
        reason instanceof HttpClientError &&
        reason.code === 'workflow_test_input_invalid' &&
        reason.fieldErrors.parameters
      ) {
        rejectInput(useJson.value ? 'json' : 'parameters', reason.fieldErrors.parameters)
        return
      }
    }
    error.value = errorText(
      reason,
      recovery.value ? '创建结果尚未确认，请按原请求查询测试状态' : '无法创建测试，请检查输入'
    )
  } finally {
    busy.value = false
  }
}
let closeOwner = 0
async function closeTest() {
  if (!receipt.value || !recovery.value || recovery.value.closing || busy.value || closed.value)
    return
  const identity = props.identityVersion,
    workflow = props.workflowId,
    request = recovery.value.requestId,
    testSessionId = receipt.value.testSessionId,
    version = epoch
  let authSession: string | null
  try {
    authSession = localStorage.getItem(authSessionKey)
  } catch {
    error.value = '无法读取登录状态，请恢复浏览器存储后核对原测试。'
    return
  }
  const current = () =>
    operation === closeOwner &&
    version === epoch &&
    sameIdentity(identity, authSession, workflow) &&
    recovery.value?.requestId === request &&
    recovery.value.testSessionId === testSessionId
  const operation = ++closeOwner
  busy.value = true
  error.value = ''
  try {
    persist({ ...recovery.value, closing: true })
  } catch {
    busy.value = false
    error.value = '无法保存关闭记录，未发送请求；请恢复浏览器存储后重试。'
    return
  }
  try {
    const value = await api.workflowTests.close(testSessionId, { silent: true })
    if (current() && !closed.value) applyReceipt(value)
  } catch (reason) {
    claim(reason)
    if (current()) error.value = '关闭结果尚未确认，请查询原测试状态。'
  } finally {
    if (operation === closeOwner) {
      busy.value = false
      if (current() && props.modelValue) void refresh()
    }
  }
}
function waitKey(item: RuntimePendingInteraction) {
  return JSON.stringify([
    item.execution_id,
    item.run_revision,
    item.tool_wait,
    item.workflow_execution_id,
    item.suspend_ref,
    item.execution_revision,
    item.resume_action_key,
    item.checkpoint_revision
  ])
}
function replyOperation(item: RuntimePendingInteraction) {
  return recovery.value?.replyOperations?.find(
    (operation) =>
      operation.runId === item.execution_id &&
      operation.actionId === item.tool_wait?.action_id &&
      operation.generation === item.tool_wait?.generation
  )
}
function replyLocked(item: RuntimePendingInteraction) {
  if (replyUnknown[waitKey(item)] || replyOperation(item)) return true
  return (recovery.value?.replyAttempts ?? []).some((key) => {
    try {
      const original: unknown = JSON.parse(key)
      if (
        !Array.isArray(original) ||
        typeof original[0] !== 'string' ||
        !original[2] ||
        typeof original[2] !== 'object' ||
        typeof original[2].action_id !== 'string' ||
        typeof original[2].generation !== 'string'
      )
        return true
      return (
        original[0] === item.execution_id &&
        original[2].action_id === item.tool_wait?.action_id &&
        original[2].generation === item.tool_wait?.generation
      )
    } catch {
      return true
    }
  })
}
const autoCheckedReplies = new Set<string>()
function sameReply(receipt: WorkflowReplyReceipt | undefined, operation: ReplyOperation) {
  return (
    !!receipt &&
    receipt.testSessionId === operation.testSessionId &&
    receipt.sessionId === operation.sessionId &&
    receipt.inputId === operation.inputId &&
    receipt.runId === operation.runId &&
    receipt.actionId === operation.actionId &&
    receipt.generation === operation.generation &&
    receipt.kind === operation.kind &&
    /^[1-9]\d*$/.test(receipt.acceptedRevision) &&
    (operation.kind !== 'workflow' ||
      (receipt.executionId === operation.executionId &&
        receipt.suspendRef === operation.suspendRef &&
        receipt.actionKey === operation.actionKey &&
        receipt.executionRevision === operation.executionRevision))
  )
}
async function checkReply(operation: ReplyOperation, automatic = false) {
  if (
    !props.modelValue ||
    replyReceiptBusy.value ||
    !receipt.value ||
    operation.accepted ||
    receipt.value.testSessionId !== operation.testSessionId ||
    receipt.value.sessionId !== operation.sessionId
  )
    return
  const identity = props.identityVersion,
    workflow = props.workflowId,
    request = recovery.value?.requestId,
    version = epoch,
    owner = ++replyReceiptOwner
  let authSession: string | null
  try {
    authSession = localStorage.getItem(authSessionKey)
  } catch {
    if (!automatic) readError.value = '无法读取登录状态，请恢复浏览器存储后核对原回复。'
    return
  }
  const current = () =>
    owner === replyReceiptOwner &&
    version === epoch &&
    sameIdentity(identity, authSession, workflow) &&
    props.modelValue &&
    recovery.value?.requestId === request &&
    receipt.value?.testSessionId === operation.testSessionId &&
    recovery.value?.replyOperations?.some(
      (item) => item.inputId === operation.inputId && item.waitKey === operation.waitKey
    )
  replyReceiptBusy.value = true
  try {
    const result = await api.workflowTests.replyReceipt(operation, { silent: true })
    if (!current()) return
    if (!sameReply(result, operation)) {
      if (!automatic) readError.value = '尚未查到匹配的原回复回执，结果仍未确认。'
      return
    }
    try {
      persist({
        ...recovery.value!,
        replyOperations: recovery.value!.replyOperations!.map((item) =>
          item.inputId === operation.inputId && item.waitKey === operation.waitKey
            ? { ...item, accepted: true }
            : item
        )
      })
    } catch {
      readError.value = '原回复已受理，但本地记录无法更新，请恢复浏览器存储后核对。'
      return
    }
    readError.value = ''
  } catch (reason) {
    claim(reason)
    if (current() && !automatic) readError.value = '原回复核对失败，结果仍未确认，请重试核对。'
  } finally {
    if (owner === replyReceiptOwner) {
      replyReceiptBusy.value = false
      if (!automatic && current()) void refresh()
    }
  }
}
async function checkPendingReplies() {
  if (busy.value || replyReceiptBusy.value) return
  for (const operation of recovery.value?.replyOperations ?? []) {
    if (!operation.accepted && !autoCheckedReplies.has(operation.inputId)) {
      autoCheckedReplies.add(operation.inputId)
      await checkReply(operation, true)
    }
  }
}
function actions(item: RuntimePendingInteraction) {
  return (item.card?.actions ?? []).filter(
    (action) => action.type !== 'link' && typeof action.id === 'string' && action.id
  )
}
const canRespond = computed(
  () =>
    !!receipt.value &&
    receipt.value.closeStatus === 'open' &&
    !recovery.value?.closing &&
    !busy.value &&
    !closed.value
)
async function submitPending(
  response: ChatHitlResponse,
  key: string,
  item: RuntimePendingInteraction,
  messageText = ''
) {
  if (!canRespond.value || replyLocked(item)) return
  const value = receipt.value!
  const identity = props.identityVersion,
    workflow = props.workflowId
  let authSession: string | null
  try {
    authSession = localStorage.getItem(authSessionKey)
  } catch {
    error.value = '无法读取登录状态，请恢复浏览器存储后核对原测试。'
    return
  }
  const owner = ++replySubmitOwner
  const current = () =>
    owner === replySubmitOwner &&
    sameIdentity(identity, authSession, workflow) &&
    receipt.value?.testSessionId === value.testSessionId
  const supported =
    'human_input' in response
      ? response.human_input
      : 'workflow_input' in response
        ? response.workflow_input
        : 'tool_input' in response
          ? response.tool_input
          : undefined
  const operation: ReplyOperation | undefined = supported
    ? {
        waitKey: key,
        testSessionId: value.testSessionId,
        sessionId: value.sessionId,
        inputId: crypto.randomUUID(),
        runId: 'execution_id' in response ? response.execution_id : '',
        runRevision: 'run_revision' in response ? String(response.run_revision) : '',
        actionId: supported.wait.action_id,
        generation: supported.wait.generation,
        ...('workflow_input' in response
          ? {
              kind: 'workflow' as const,
              executionId: response.workflow_input.execution_ref,
              suspendRef: response.workflow_input.suspend_ref,
              actionKey: response.workflow_input.action_key,
              executionRevision: response.workflow_input.execution_revision
            }
          : { kind: 'tool_input' in response ? ('tool' as const) : ('human' as const) })
      }
    : undefined
  busy.value = true
  error.value = ''
  replyUnknown[key] = true
  try {
    persist({
      ...recovery.value!,
      ...(operation
        ? { replyOperations: [...(recovery.value!.replyOperations ?? []), operation] }
        : { replyAttempts: [...new Set([...(recovery.value!.replyAttempts ?? []), key])] })
    })
  } catch {
    delete replyUnknown[key]
    busy.value = false
    error.value = '无法保存回复记录，请恢复浏览器存储后重试。'
    return
  }
  try {
    await api.chat.submit({
      session_id: value.sessionId,
      agent_id: value.agentId,
      message: messageText,
      ...(operation ? { client_message_id: operation.inputId } : {}),
      hitl_response: response,
      context: { end_user_id: value.endUserId }
    })
    if (current()) delete replies[key]
  } catch (reason) {
    claim(reason)
  } finally {
    if (owner === replySubmitOwner) {
      busy.value = false
      if (current() && props.modelValue) void refresh()
    }
  }
}
function respond(item: RuntimePendingInteraction, action?: string) {
  const key = waitKey(item)
  try {
    if (
      typeof item.run_revision !== 'string' ||
      !/^[1-9][0-9]*$/.test(item.run_revision) ||
      !item.tool_wait?.action_id ||
      !/^[1-9][0-9]*$/.test(item.tool_wait.generation)
    )
      throw Error('待办身份不完整，请重新查询测试状态')
    if (item.interaction_type === 'user_input') {
      if (!replies[key]?.trim()) throw Error('请先填写回复')
      void submitPending(
        {
          execution_id: item.execution_id,
          run_revision: item.run_revision,
          human_input: { wait: { ...item.tool_wait }, text: replies[key]! }
        },
        key,
        item,
        replies[key]!
      )
    } else {
      if (
        !item.workflow_execution_id ||
        !item.suspend_ref ||
        !item.execution_revision ||
        !/^[1-9][0-9]*$/.test(item.execution_revision) ||
        !item.resume_action_key
      )
        throw Error('工作流待办身份不完整，请重新查询测试状态')
      const actionLabel = actions(item).find((candidate) => candidate.id === action)?.label
      const replyText = replies[key] ?? ''
      void submitPending(
        {
          execution_id: item.execution_id,
          run_revision: item.run_revision,
          workflow_input: {
            wait: { ...item.tool_wait },
            execution_ref: item.workflow_execution_id,
            suspend_ref: item.suspend_ref,
            execution_revision: item.execution_revision,
            action_key: item.resume_action_key,
            response: {
              schema_id: 'application/json',
              canonical_json: JSON.stringify({
                ...(action ? { action } : {}),
                response: replies[key] ?? ''
              })
            }
          }
        },
        key,
        item,
        actionLabel
          ? `已选择：${actionLabel}${replyText.trim() ? '\n' + replyText : ''}`
          : replyText
      )
    }
  } catch (reason) {
    error.value = errorText(reason, '无法提交此待办，请重新查询')
  }
}
function newTest() {
  if (!closed.value || choosingHistory.value) return
  closeOwner++
  busy.value = false
  stopReads()
  persist(undefined)
  receipt.value = undefined
  history.value = undefined
  trace.value = undefined
  error.value = ''
  readError.value = ''
  options.value = undefined
  void loadOptions()
}
async function loadHistory(more = false) {
  if (historyLoading.value || !props.workflowId) return
  historyOpen.value = true
  historyLoading.value = true
  error.value = ''
  const version = ++historyReadVersion,
    workflow = props.workflowId,
    identity = props.identityVersion,
    authSession = localStorage.getItem(authSessionKey)
  try {
    const page = await api.workflowTests.history(
      workflow,
      more ? (historyBeforeId.value ?? undefined) : undefined,
      { silent: true }
    )
    if (
      !props.modelValue ||
      version !== historyReadVersion ||
      !sameIdentity(identity, authSession, workflow)
    )
      return
    testHistory.value = more ? [...testHistory.value, ...page.items] : page.items
    historyBeforeId.value = page.nextBeforeId
    historyLoaded.value = true
  } catch (reason) {
    claim(reason)
    if (
      props.modelValue &&
      version === historyReadVersion &&
      sameIdentity(identity, authSession, workflow)
    )
      error.value = errorText(reason, '无法读取测试历史，请重试')
  } finally {
    if (version === historyReadVersion) historyLoading.value = false
  }
}
const canChooseHistory = computed(
  () =>
    !busy.value &&
    !loading.value &&
    !savingAndTesting.value &&
    (!recovery.value ||
      (closed.value &&
        !initialUnknown.value &&
        !recovery.value.replyOperations?.some((item) => !item.accepted)))
)
async function chooseHistory(item: WorkflowTestHistoryItem) {
  if (!canChooseHistory.value) return
  error.value = ''
  if (recovery.value?.testSessionId === item.testSessionId) {
    historyOpen.value = false
    await refresh()
    return
  }
  const workflow = props.workflowId,
    identity = props.identityVersion,
    authSession = localStorage.getItem(authSessionKey)
  stopReads()
  const version = epoch
  choosingHistory.value = true
  busy.value = true
  try {
    const value = await api.workflowTests.get(item.testSessionId, { silent: true })
    if (!props.modelValue || version !== epoch || !sameIdentity(identity, authSession, workflow))
      return
    if (value.testSessionId !== item.testSessionId || value.source.workflowId !== workflow)
      throw Error('历史记录与当前工作流不匹配，请刷新列表')
    // 历史选择只恢复读取；没有 Run 回执不代表初始输入从未发送，不能自动补发。
    persist({
      requestId: value.requestId,
      testSessionId: value.testSessionId,
      initial: value.runId ? 'submitted' : 'unknown',
      closing: value.closeStatus !== 'open'
    })
    receipt.value = undefined
    history.value = undefined
    trace.value = undefined
    readError.value = ''
    Object.keys(replies).forEach((key) => delete replies[key])
    Object.keys(replyUnknown).forEach((key) => delete replyUnknown[key])
    autoCheckedReplies.clear()
    applyReceipt(value)
    historyOpen.value = false
    await refresh()
  } catch (reason) {
    claim(reason)
    if (version === epoch && sameIdentity(identity, authSession, workflow))
      error.value = errorText(reason, '无法打开测试记录，请重试')
  } finally {
    if (version === epoch && sameIdentity(identity, authSession, workflow)) {
      choosingHistory.value = false
      busy.value = false
    }
  }
}
let recoveryScope = ''
let formOwner = ''
watch(
  [() => props.modelValue, sourceKey, () => props.identityVersion],
  () => {
    stopReads()
    loading.value = false
    sourceConflict.value = false
    const owner = JSON.stringify([props.identityVersion, localStorage.getItem(authSessionKey)])
    const scope = JSON.stringify([owner, props.workflowId])
    if (scope !== recoveryScope) {
      choosingHistory.value = false
      historyReadVersion++
      historyLoading.value = false
      historyLoaded.value = false
      historyOpen.value = false
      testHistory.value = []
      historyBeforeId.value = null
      closeOwner++
      busy.value = false
      recoveryScope = scope
      recovery.value = undefined
      recoveryStorageError.value = false
      receipt.value = undefined
      history.value = undefined
      trace.value = undefined
      replyReceiptOwner++
      replySubmitOwner++
      replyReceiptBusy.value = false
      autoCheckedReplies.clear()
      for (const map of [replies, replyUnknown]) Object.keys(map).forEach((key) => delete map[key])
      if (formOwner && owner !== formOwner) {
        formDrafts.clear()
        formBaselines.clear()
        dirtyCachedForms.clear()
        currentForm = ''
      }
      formOwner = owner
    }
    if (!props.modelValue) {
      if (choosingHistory.value) {
        choosingHistory.value = false
        busy.value = false
      }
      historyReadVersion++
      historyLoading.value = false
      replyReceiptOwner++
      replyReceiptBusy.value = false
      autoCheckedReplies.clear()
      loading.value = false
      return
    }
    activateForm()
    try {
      if (!recovery.value) restoreRecovery()
      recoveryStorageError.value = false
    } catch {
      recoveryStorageError.value = true
      error.value = '无法读取原测试请求，请检查站点存储后重试'
      return
    }
    if (recovery.value) void refresh()
    else void loadOptions()
  },
  { immediate: true }
)
useUnsavedChanges({
  dirty: () => formDirty() || Object.values(replies).some((value) => !!value.trim()),
  busy: () => busy.value
})
onBeforeUnmount(() => {
  disposed = true
  stopReads()
})
</script>
<template>
  <ElDrawer
    v-model="open"
    title="工作流测试"
    size="min(800px, 100vw)"
    append-to-body
    :destroy-on-close="false"
  >
    <div class="workflow-test-panel">
      <FeedbackNotice
        v-if="error && !(recovery && (!receipt || initialUnknown))"
        :title="error"
        type="error"
        :closable="false"
      />
      <FeedbackNotice
        v-if="readError && !(recovery && (!receipt || initialUnknown))"
        :title="readError"
        type="warning"
        :closable="false"
      />
      <section aria-label="测试历史" class="test-history">
        <div class="admin-actions">
          <ElButton
            :disabled="!workflowId"
            :aria-expanded="historyOpen"
            @click="historyOpen ? (historyOpen = false) : loadHistory()"
            >{{ historyOpen ? '收起测试历史' : '测试历史' }}</ElButton
          >
          <ElButton v-if="historyOpen" :loading="historyLoading" @click="loadHistory()"
            >刷新历史</ElButton
          >
        </div>
        <template v-if="historyOpen">
          <p class="admin-field-help">
            当前账号在此工作流发起的测试，重新登录后仍可查看。选择记录不会重新执行测试。
          </p>
          <p v-if="recovery && !canChooseHistory" class="admin-field-help">
            请先处理当前测试并关闭，结果未确认时保留原请求。
          </p>
          <p v-if="historyLoading && !historyLoaded" role="status">正在读取测试历史…</p>
          <p v-else-if="historyLoaded && !testHistory.length" role="status">
            还没有测试记录。填写下方测试消息，创建首次测试。
          </p>
          <ul v-if="testHistory.length" class="test-history-list">
            <li v-for="item in testHistory" :key="item.testSessionId">
              <div>
                <time :datetime="item.createdAt">{{
                  new Date(item.createdAt).toLocaleString()
                }}</time>
                <span>
                  ·
                  {{
                    item.sourceKind === 'draft'
                      ? '草稿修订 ' + item.draftRevision
                      : publications.find((value) => value.id === item.definitionVersionId)
                          ?.label || '已发布版本'
                  }}
                  ·
                  {{
                    item.status === 'closed'
                      ? '已关闭'
                      : item.status === 'closing'
                        ? '正在关闭'
                        : '未关闭'
                  }}</span
                >
                <p class="test-history-message">{{ item.initialMessage }}</p>
              </div>
              <ElButton
                :disabled="!canChooseHistory"
                :aria-label="'查看测试：' + item.initialMessage"
                @click="chooseHistory(item)"
                >查看记录</ElButton
              >
            </li>
          </ul>
          <ElButton v-if="historyBeforeId" :loading="historyLoading" @click="loadHistory(true)"
            >更早的测试</ElButton
          >
        </template>
      </section>
      <template v-if="!recovery">
        <ElForm
          ref="testForm"
          label-position="top"
          @submit.prevent="createAndTest"
          @keydown.capture="guardFormEnter"
          :disabled="locked"
        >
          <ElFormItem label="测试目标">
            <ElSelect v-model="sourceChoice" :options="sourceOptions" aria-label="测试目标" />
          </ElFormItem>
          <p v-if="needsSave && !sourceConflict" class="test-warning" role="status">
            {{
              draftRevision === undefined
                ? '请先保存工作流草稿，再配置测试。'
                : '当前草稿有未保存修改，请先保存后测试。测试消息与参数会保留。'
            }}
          </p>
          <ElButton
            v-if="needsSave && !sourceConflict"
            v-permission="
              draftRevision === undefined
                ? ['foundation.workflows.create']
                : ['foundation.workflows.update']
            "
            :disabled="disabled || busy"
            @click="emit('save')"
            >先保存草稿</ElButton
          >
          <p v-else-if="dirty && source?.kind === 'publication'" class="admin-field-help">
            本次测试所选发布版本，不包含未保存的草稿修改。
          </p>
          <ElAlert
            v-if="!source && !needsSave"
            title="请先保存工作流草稿，再创建测试。"
            type="info"
            :closable="false"
          />
          <p class="admin-field-help">
            仅测试已保存的确定版本。本阶段不支持脚本、异步任务、并行、子工作流及 Agentic 节点。
          </p>
          <ElSkeleton v-if="loading && !options" :rows="4" animated />
          <ElButton
            v-if="sourceConflict"
            :disabled="disabled || busy || loading"
            @click="emit('refresh-draft')"
            >读取最新草稿</ElButton
          >
          <ElButton v-else-if="!options && source && !loading" @click="loadOptions"
            >重新读取测试选项</ElButton
          >
          <template v-if="options">
            <p class="test-target">{{ sourceLabel }}</p>
            <ElFormItem
              label="测试消息"
              required
              :error="inputError?.field === 'message' ? inputError.message : undefined"
              :data-test-input-error="inputError?.field === 'message'"
            >
              <ElInput
                :model-value="userInput"
                @update:model-value="setUserInput"
                type="textarea"
                :rows="3"
                aria-label="测试消息"
                placeholder="填写希望此工作流处理的测试消息"
              />
            </ElFormItem>
            <section
              aria-label="测试参数"
              :data-test-input-error="inputError?.field === 'parameters'"
            >
              <p
                v-if="inputError?.field === 'parameters'"
                class="workflow-test-input-error"
                role="alert"
              >
                {{ inputError.message }}
              </p>
              <div class="test-section-heading">
                <h3>测试参数</h3>
                <ElButton
                  v-if="inputFields"
                  text
                  :aria-pressed="useJson"
                  @click="toggleJson(!jsonMode)"
                  >{{ useJson ? '按字段填写' : 'JSON 输入' }}</ElButton
                >
              </div>
              <ElFormItem
                v-if="useJson"
                :error="inputError?.field === 'json' ? inputError.message : undefined"
                :data-test-input-error="inputError?.field === 'json'"
              >
                <CodeEditor
                  :model-value="parameterJson"
                  label="测试参数 JSON"
                  language="json"
                  height="180px"
                  :readonly="locked"
                  @update:model-value="setParameterJson"
                />
              </ElFormItem>
              <template v-else>
                <p v-if="!inputFields?.length" class="admin-field-help">
                  此版本没有声明输入字段，可直接填写测试消息。
                </p>
                <ElFormItem
                  v-for="(field, index) in inputFields"
                  :key="field.key"
                  :label="field.label"
                  :required="field.required"
                  :error="
                    inputError?.field === 'parameter:' + field.key ? inputError.message : undefined
                  "
                  :data-test-input-error="inputError?.field === 'parameter:' + field.key"
                >
                  <ElSelect
                    v-if="field.choices || field.type === 'boolean'"
                    v-described-by="
                      ['number', 'integer'].includes(field.type) &&
                      (field.minimum !== undefined || field.maximum !== undefined)
                        ? `${rangeId}-${index}`
                        : undefined
                    "
                    :model-value="selectValue(parameters[field.key])"
                    @update:model-value="parameterOverrides[field.key] = $event"
                    :aria-label="field.label"
                    clearable
                    :value-on-clear="() => undefined"
                  >
                    <ElOption
                      v-for="value in field.choices ?? [true, false]"
                      :key="String(value)"
                      :value="value"
                      :label="typeof value === 'boolean' ? (value ? '是' : '否') : String(value)"
                    />
                  </ElSelect>
                  <ElInput
                    v-else-if="['number', 'integer'].includes(field.type)"
                    v-described-by="
                      field.minimum !== undefined || field.maximum !== undefined
                        ? `${rangeId}-${index}`
                        : undefined
                    "
                    :model-value="textValue(parameters[field.key])"
                    inputmode="decimal"
                    :aria-label="field.label"
                    :aria-describedby="
                      field.minimum !== undefined || field.maximum !== undefined
                        ? `${rangeId}-${index}`
                        : undefined
                    "
                    @update:model-value="parameterOverrides[field.key] = $event"
                  />
                  <ElInput
                    v-else
                    :model-value="textValue(parameters[field.key])"
                    :aria-label="field.label"
                    @update:model-value="parameterOverrides[field.key] = $event"
                  />
                  <p
                    v-if="
                      ['number', 'integer'].includes(field.type) &&
                      (field.minimum !== undefined || field.maximum !== undefined)
                    "
                    :id="`${rangeId}-${index}`"
                    class="admin-field-help"
                  >
                    {{ field.minimum !== undefined ? `最小值 ${field.minimum}` : ''
                    }}{{ field.minimum !== undefined && field.maximum !== undefined ? ' · ' : ''
                    }}{{ field.maximum !== undefined ? `最大值 ${field.maximum}` : '' }}
                  </p>
                </ElFormItem>
              </template>
            </section>
            <section
              v-if="configFields.length"
              aria-label="测试安装参数"
              :data-test-input-error="inputError?.field === 'config'"
            >
              <h3>安装参数</h3>
              <p v-if="inputError?.field === 'config'" class="test-warning" role="alert">
                {{ inputError.message }}
              </p>
              <ElFormItem
                v-for="field in configFields"
                :key="field.key"
                :label="field.label || field.key"
                :required="field.required"
              >
                <ElSelect
                  v-if="field.type === 'boolean' || field.type === 'enum'"
                  :model-value="selectValue(config[field.key])"
                  @update:model-value="configOverrides[field.key] = $event ?? null"
                  :aria-label="'安装参数 ' + (field.label || field.key)"
                  clearable
                  :value-on-clear="() => undefined"
                >
                  <ElOption
                    v-for="value in field.type === 'boolean'
                      ? [true, false]
                      : (field.enum_values ?? [])"
                    :key="String(value)"
                    :value="value"
                    :label="typeof value === 'boolean' ? (value ? '是' : '否') : value"
                  />
                </ElSelect>
                <ElInput
                  v-else-if="['integer', 'number'].includes(field.type)"
                  :model-value="textValue(config[field.key])"
                  inputmode="decimal"
                  :aria-label="'安装参数 ' + (field.label || field.key)"
                  @update:model-value="configOverrides[field.key] = $event"
                />
                <ElInput
                  v-else
                  :model-value="textValue(config[field.key])"
                  :type="field.type === 'textarea' ? 'textarea' : 'text'"
                  :aria-label="'安装参数 ' + (field.label || field.key)"
                  @update:model-value="configOverrides[field.key] = $event"
                />
              </ElFormItem>
            </section>
            <section v-if="options.capabilitySlots.length" aria-label="测试能力绑定">
              <h3>测试能力</h3>
              <ElFormItem
                v-for="slot in options.capabilitySlots"
                :key="slot.slot"
                :label="slot.slot"
                :required="slot.required"
              >
                <ElSelect
                  v-model="selections[slot.slot]"
                  filterable
                  :aria-label="'测试能力 ' + slot.slot"
                  :clearable="!slot.required"
                  placeholder="选择服务端允许的测试候选"
                  @change="delete invalidatedSlots[slot.slot]"
                >
                  <ElOption
                    v-for="candidate in slot.candidates"
                    :key="candidateKey(candidate)"
                    :value="candidateKey(candidate)"
                    :label="candidate.label"
                  />
                </ElSelect>
                <p
                  v-if="invalidatedSlots[slot.slot] && !selections[slot.slot]"
                  class="test-warning"
                  role="status"
                >
                  之前选择的测试候选已不可用，请重新选择。
                </p>
                <p v-if="!slot.candidates.length" class="test-warning">
                  暂无可用测试候选，请联系管理员检查测试部署或知识发布版本。
                </p>
              </ElFormItem>
            </section>
            <details class="test-budget">
              <summary>测试额度与限制</summary>
              <p class="admin-field-help">已采用服务端推荐额度，可在允许的范围内调整。</p>
              <div class="admin-form-grid">
                <ElFormItem v-for="field in budgetFields" :key="field.key" :label="field.label">
                  <ElInputNumber
                    v-if="budget"
                    v-model="budget[field.key]"
                    :min="1"
                    :max="options.budget.maximum[field.key]"
                    :precision="0"
                    :aria-label="field.label"
                  />
                </ElFormItem>
              </div>
              <ul>
                <li v-for="restriction in options.restrictions" :key="restriction">
                  {{ restriction }}
                </li>
              </ul>
            </details>
            <p class="test-cost" role="note">{{ options.costNotice }}</p>
            <ElButton
              v-if="needsSave && source?.kind === 'draft' && options && saveDraft"
              v-permission="['foundation.workflows.update']"
              type="primary"
              :loading="savingAndTesting"
              :disabled="disabled || busy || loading"
              @click="saveAndTest"
              >保存并测试</ElButton
            >
            <ElButton
              type="primary"
              native-type="submit"
              :loading="busy"
              :disabled="disabled || needsSave || loading || !source"
              >创建并测试</ElButton
            >
          </template>
        </ElForm>
      </template>
      <section v-else aria-label="测试结果">
        <p v-if="receipt" class="test-target">
          {{ sourceLabel }} · {{ statusLabels[receipt.status] || receipt.status }}
        </p>
        <ElAlert
          v-if="!receipt || initialUnknown"
          :title="busy ? '正在准备测试' : loading ? '正在查询测试状态' : '结果尚未确认'"
          :type="busy || loading ? 'info' : 'warning'"
          :closable="false"
        >
          <p v-if="!busy && !loading && (readError || error)">{{ readError || error }}</p>
          <p v-if="busy || loading">请等待当前请求完成。系统会保留原请求，不会重复提交。</p>
          <p v-else>请查询原测试状态。系统会保留原请求，不会重新创建测试或重复发送初始输入。</p>
        </ElAlert>
        <p v-if="receipt?.blockingReason" class="test-warning" role="status">
          {{ receipt.blockingReason }}
        </p>
        <div v-if="recovery.replyAttempts?.length" class="test-warning" role="status">
          部分待办回复未记录可核对的原输入身份，请联系管理员核实，不要重复提交。
        </div>
        <div
          v-for="operation in recovery.replyOperations ?? []"
          :key="operation.inputId"
          role="status"
        >
          <p v-if="operation.accepted">原待办回复已受理，后续运行状态请以测试结果为准。</p>
          <template v-else>
            <p v-if="busy || loading || replyReceiptBusy">正在确认原待办回复，请稍候。</p>
            <p v-else>原待办回复结果尚未确认，请核对原回复；不会重复提交。</p>
            <ElButton
              :loading="replyReceiptBusy"
              :disabled="busy || loading || replyReceiptBusy"
              @click="checkReply(operation)"
              >核对原回复</ElButton
            >
          </template>
        </div>
        <div class="admin-actions">
          <ElButton :loading="loading" :disabled="busy && !recovery.closing" @click="refresh"
            >查询测试状态</ElButton
          >
          <ElButton v-if="canStartExisting" type="primary" :loading="busy" @click="startInitial"
            >开始已创建的测试</ElButton
          >
          <ElButton
            v-if="receipt && !closed"
            :loading="busy"
            :disabled="recovery.closing"
            @click="closeTest"
            >{{ runFinished ? '关闭测试并保留记录' : '取消并关闭测试' }}</ElButton
          >
          <ElButton v-if="closed" :disabled="choosingHistory" @click="newTest">开始新测试</ElButton>
        </div>
        <p v-if="recovery.closing && !closed" class="test-warning" role="status">
          已请求关闭，正在确认运行是否结束；确认前不会接受新的输入。
        </p>
        <p
          v-if="receipt && !closed && !recovery.closing && receipt.status !== 'uncertain'"
          class="admin-field-help"
        >
          {{
            runFinished
              ? '本次执行已结束。关闭测试后仍保留消息与执行记录，并可开始新测试。'
              : canStartExisting
                ? '测试资源已创建，尚未提交初始输入。可开始已创建的测试，或关闭并保留记录。'
                : '关闭面板后测试仍会继续。可重新打开查询，或选择“取消并关闭测试”。'
          }}
        </p>
        <template v-if="receipt">
          <BudgetTerminationNotice :termination="trace?.termination ?? null" />
          <ElDescriptions v-if="trace" :column="2" border>
            <ElDescriptionsItem label="模型调用">{{
              trace.usage_summary.calls
            }}</ElDescriptionsItem>
            <ElDescriptionsItem label="Token">{{
              trace.usage_summary.tokens ??
              (trace.summary.coverage?.status === 'NO_CALLS'
                ? observationCoverage(trace.summary.coverage.status)
                : '未知')
            }}</ElDescriptionsItem>
            <ElDescriptionsItem label="费用">
              {{ costSummary }}
              <p class="admin-field-help" role="status">{{ costCoverage }}</p>
            </ElDescriptionsItem>
            <ElDescriptionsItem label="用量未知调用">{{
              trace.usage_summary.unknown_usage_calls
            }}</ElDescriptionsItem>
          </ElDescriptions>
          <RouterLink
            v-if="receipt.runId"
            class="test-trace-link"
            :to="{
              path: '/admin/chat/sessions/' + encodeURIComponent(receipt.sessionId) + '/trace',
              query: { root_input_id: receipt.initialInputId }
            }"
            target="_blank"
            rel="noopener noreferrer"
            >查看完整执行追踪与用量（新标签页）</RouterLink
          >
          <details>
            <summary>测试回执</summary>
            <dl>
              <dt>测试会话</dt>
              <dd>{{ receipt.testSessionId }}</dd>
              <dt>源摘要</dt>
              <dd>{{ receipt.source.hash }}</dd>
              <dt>到期时间</dt>
              <dd>{{ receipt.expiresAt }}</dd>
              <dt>运行状态</dt>
              <dd>{{ receipt.runStatus ?? '尚无运行回执' }}</dd>
            </dl>
          </details>
          <section v-for="item in pending" :key="waitKey(item)" class="test-pending">
            <h3>{{ item.card?.title || item.question || '需要你的回复' }}</h3>
            <p v-if="replyLocked(item)" class="test-warning" role="status">
              {{
                replyOperation(item)?.accepted
                  ? '原回复已受理，正在更新待办状态；不会重复提交。'
                  : busy || loading || replyReceiptBusy
                    ? '正在确认原待办回复，请稍候。'
                    : '此回复结果尚未确认，请核对原回复；不会重复提交。'
              }}
            </p>
            <ToolInputForm
              v-if="item.interaction_type === 'tool_input'"
              :pending="item"
              :busy="!canRespond || replyLocked(item)"
              @respond="submitPending($event, waitKey(item), item)"
            />
            <ElForm
              v-else
              label-position="top"
              :disabled="!canRespond || replyLocked(item)"
              @submit.prevent="respond(item)"
              @keydown.capture="guardFormEnter"
            >
              <p>{{ item.card?.body || item.card?.message || item.question }}</p>
              <ElFormItem
                :label="item.interaction_type === 'user_input' ? '待办回复' : '补充说明（可选）'"
                :required="item.interaction_type === 'user_input'"
                ><ElInput
                  v-model="replies[waitKey(item)]"
                  type="textarea"
                  :rows="3"
                  :aria-label="'待办回复 ' + item.execution_id"
                  :placeholder="
                    actions(item).length ? '可直接点击下方按钮，也可补充说明' : '填写回复内容'
                  "
              /></ElFormItem>
              <ElButton v-if="!actions(item).length" native-type="submit" type="primary"
                >提交回复</ElButton
              >
              <ElButton
                v-for="action in actions(item)"
                :key="action.id"
                @click="respond(item, action.id)"
                >{{ action.label }}</ElButton
              >
            </ElForm>
          </section>
          <section aria-label="测试消息记录">
            <h3>消息</h3>
            <ElButton
              v-if="history?.has_more"
              :loading="loading"
              :disabled="loading || busy"
              @click="olderMessages"
            >
              加载较早测试消息
            </ElButton>
            <p v-if="!history?.messages.length" class="admin-field-help">
              尚无公开消息记录，可查询测试状态更新。
            </p>
            <article
              v-for="{ item, output, messages, empty } in testMessages"
              :key="item.message_id"
            >
              <strong>{{
                item.role === 'user'
                  ? item.message_id === receipt.initialInputId
                    ? '测试输入'
                    : '待办回复'
                  : item.role === 'assistant'
                    ? '工作流输出'
                    : item.role
              }}</strong>
              <p v-if="empty" class="admin-field-help">
                此版本返回了空对象。请检查“工作流信息 →
                能力治理”的导出字段；要返回输出节点的文字，请开启“返回输出节点消息”并保存后新建测试。
              </p>
              <div v-for="(result, index) in messages ?? []" :key="index">
                <MarkdownContent v-if="result.content" :content="result.content" />
                <section v-if="result.card" class="test-output-card" aria-label="展示卡片">
                  <h4 v-if="result.card.title">{{ result.card.title }}</h4>
                  <MarkdownContent v-if="result.card.body" :content="result.card.body" />
                  <dl v-if="result.card.fields.length">
                    <template v-for="(field, fieldIndex) in result.card.fields" :key="fieldIndex">
                      <dt>{{ field.label }}</dt>
                      <dd>
                        {{ field.value }}
                        <p v-if="field.description">{{ field.description }}</p>
                      </dd>
                    </template>
                  </dl>
                  <a
                    v-for="(link, linkIndex) in result.card.links"
                    :key="linkIndex"
                    :href="link.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    >{{ link.label }}</a
                  >
                </section>
              </div>
              <details v-if="output" :open="!messages?.length">
                <summary>完整输出（JSON）</summary>
                <CodeEditor :model-value="output" label="工作流完整输出" language="json" readonly />
              </details>
              <MarkdownContent v-else-if="item.content.trim()" :content="item.content" />
              <p v-else class="admin-field-help">
                {{ item.role === 'user' ? '此条交互未附加文字。' : '此条消息没有文字内容。' }}
              </p>
            </article>
          </section>
        </template>
      </section>
    </div>
  </ElDrawer>
</template>
<style scoped>
.test-output-card {
  margin-block: 12px;
  padding: 16px;
  border: 1px solid var(--admin-border);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.test-output-card h4 {
  margin: 0 0 12px;
}
.test-output-card dt {
  color: var(--admin-muted);
}
.test-output-card dd {
  margin: 4px 0 12px;
}
.test-output-card a {
  display: inline-block;
  margin-right: 12px;
  color: var(--admin-accent);
}
.workflow-test-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.workflow-test-panel h3 {
  font-size: 15px;
  margin-block: 12px;
}
.workflow-test-input-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
.workflow-test-input-error,
.workflow-test-panel :deep([data-test-input-error] .el-form-item__error) {
  position: static;
  width: 100%;
  line-height: 1.5;
}
.test-history-list {
  list-style: none;
  padding: 0;
  margin: 12px 0;
}
.test-history-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding-block: 12px;
  border-bottom: 1px solid var(--admin-border);
}
.test-history-list li > div {
  flex: 1 1 240px;
  min-width: 0;
  color: var(--admin-muted);
}
.test-history-message {
  color: var(--admin-text);
  margin: 4px 0 0;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.test-section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.test-target {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.test-warning {
  color: var(--el-color-warning-dark-2);
  line-height: 1.5;
}
.test-cost {
  line-height: 1.6;
  color: var(--admin-text);
}
.test-trace-link {
  color: var(--el-color-primary);
  text-underline-offset: 3px;
}
.test-trace-link:hover {
  color: var(--el-color-primary-light-3);
}
.test-trace-link:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 3px;
  border-radius: 2px;
}
.test-budget summary,
details summary {
  cursor: pointer;
  min-height: 28px;
}
.test-budget ul {
  padding-left: 20px;
  line-height: 1.5;
}
.test-pending {
  padding: 12px;
  border: 1px solid var(--admin-border);
  border-radius: 8px;
}
article {
  margin-block: 12px;
  padding-block: 8px;
  border-bottom: 1px solid var(--admin-border);
}
dd {
  margin: 4px 0 12px;
  overflow-wrap: anywhere;
}
</style>
