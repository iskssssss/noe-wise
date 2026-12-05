<template>
  <AdminPage title="人工接管" description="领取工单并向会话发送可追踪的人工回复。"
    ><FeedbackNotice
      v-if="error || loadError"
      :title="error || loadError"
      :closable="false"
      type="error"
    />
    <p v-if="actionStorageError && !open" role="status">{{ actionStorageError }}</p>
    <section v-if="pendingAction && !open" class="admin-card" role="status">
      原工单操作结果尚未确认，命令 {{ pendingAction.commandId }}。
      <ElButton :loading="busy" @click="viewTicket(pendingAction.id, '', true)"
        >重新读取原工单</ElButton
      >
    </section>
    <ElForm class="admin-toolbar admin-card" label-position="top" @submit.prevent="reload">
      <ElFormItem label="工单状态">
        <ElSelect
          v-described-by="formTipId + '-group-0'"
          :aria-describedby="formTipId + '-group-0'"
          v-model="status"
          clearable
          :disabled="loading || busy"
          style="width: 180px"
          placeholder="全部状态"
          @change="changeStatus"
          ><ElOption
            v-for="option in data?.statuses ?? []"
            :key="option.value"
            :value="option.value"
            :label="option.label"
        /></ElSelect> </ElFormItem
      ><ElButton @click="reload" :loading="loading" :disabled="busy">刷新</ElButton>

      <FieldTip :id="formTipId + '-group-0'">选择工单处理状态；清除选择后显示全部状态。</FieldTip>
    </ElForm>
    <ElTable
      table-layout="auto"
      :data="data?.items ?? []"
      v-loading="loading"
      :empty-text="
        !data && (loading || loadError)
          ? loading
            ? '正在读取工单…'
            : '工单列表尚未读取，请刷新重试'
          : status
            ? `暂无${ticketStatusLabel(status)}工单，可查看全部状态。`
            : '暂无可查看的工单。需要人工协助时，可在调试会话的“任务”页签创建工单。'
      "
      ><ElTableColumn
        min-width="200"
        show-overflow-tooltip
        prop="user"
        label="用户"
      /><ElTableColumn
        min-width="280"
        show-overflow-tooltip
        prop="reason"
        label="接管原因"
      /><ElTableColumn width="96" prop="priority" label="优先级" /><ElTableColumn
        width="128"
        show-overflow-tooltip
        label="状态"
        ><template #default="{ row }">{{ ticketStatusLabel(row.status) }}</template></ElTableColumn
      ><ElTableColumn
        min-width="200"
        show-overflow-tooltip
        prop="assigned_to"
        label="处理人"
      /><ElTableColumn width="210" class-name="admin-table-actions" label="操作"
        ><template #default="{ row }"
          ><ElButton
            v-if="row.status === 'pending' && can('foundation.handoff.update')"
            type="primary"
            link
            :disabled="busy || !!pendingReply || !!pendingAction"
            @click="claim(row as HandoffTicket)"
            >领取并处理</ElButton
          ><ElButton
            link
            @click="view(row as HandoffTicket)"
            :disabled="busy || !!pendingReply || !!pendingAction"
            >查看工单</ElButton
          ></template
        ></ElTableColumn
      ></ElTable
    >
    <div v-if="data && !data.items.length && !loading && !loadError" class="admin-toolbar">
      <ElButton v-if="status" :disabled="busy" @click="changeStatus('')">查看全部状态</ElButton>
      <RouterLink
        v-if="can('foundation.sessions.read') && can('foundation.handoff.create')"
        to="/admin/chat"
        >前往调试会话</RouterLink
      >
    </div>
    <ElDrawer
      v-model="open"
      :title="'人工接管 · ' + (detail?.ticket.user ?? '工单')"
      size="760px"
      :before-close="requestClose"
      append-to-body
      direction="rtl"
      :close-on-click-modal="false"
      :close-on-press-escape="!busy && !pendingReply && !pendingAction"
      :show-close="!busy && !pendingReply && !pendingAction"
      class="admin-drawer"
      ><FeedbackNotice v-if="error" :title="error" type="error" :closable="false" role="alert" />
      <ElAlert
        v-if="pendingReply"
        :title="`回复发送结果尚未确认，原命令 ${pendingReply.commandId}。请点击“刷新状态”只读核对；未查到不代表失败。${pendingReply.text ? '原回复仍在当前页面。' : '原正文未保存在浏览器，请勿重复发送。'}`"
        type="warning"
        :closable="false"
      />
      <ElAlert
        v-else-if="pendingAction"
        :title="`工单操作结果尚未确认，原命令 ${pendingAction.commandId}。请点击刷新状态核对；未查到不代表失败。`"
        type="warning"
        :closable="false"
      />
      <ElAlert
        v-else-if="refreshRequired"
        title="当前工单信息需要更新。请点击“刷新状态”核对处理结果，避免重复提交。"
        type="warning"
        :closable="false"
      />
      <p v-if="replyStorageError" role="status">{{ replyStorageError }}</p>
      <p v-if="replyObservationFailed" role="status">自动读取回复进展已停止，请手动刷新状态。</p>
      <p v-if="actionStorageError" role="status">{{ actionStorageError }}</p>
      <div
        v-if="
          pendingAction?.action === 'resolve' && !resolution && can('foundation.handoff.update')
        "
      >
        <p>请重新输入原解决说明；仅内容一致时才能继续原请求。</p>
        <ElInput v-model="actionRecoveryText" type="textarea" aria-label="重新输入原解决说明" />
      </div>
      <ElButton
        v-if="pendingAction && can('foundation.handoff.update')"
        :disabled="busy || !!actionStorageError"
        @click="continueAction"
        >继续原工单操作</ElButton
      >
      <div v-if="pendingReply && !pendingReply.text && can('foundation.handoff.update')">
        <p>请重新输入原回复内容；仅在摘要与原内容一致时才能继续原请求。</p>
        <ElInput v-model="recoveryText" type="textarea" aria-label="重新输入原回复" />
      </div>
      <ElButton
        v-if="pendingReply && can('foundation.handoff.update')"
        :disabled="busy || !!replyStorageError"
        @click="continueReply"
        >继续原回复</ElButton
      >
      <template v-if="detail"
        ><ElDescriptions :column="1" border
          ><ElDescriptionsItem label="用户">{{ detail.ticket.user }}</ElDescriptionsItem
          ><ElDescriptionsItem label="原因">{{ detail.ticket.reason }}</ElDescriptionsItem
          ><ElDescriptionsItem label="状态">{{
            ticketStatusLabel(detail.ticket.status)
          }}</ElDescriptionsItem>
          <ElDescriptionsItem v-if="detail.ticket.resolution_note" label="解决说明">{{
            detail.ticket.resolution_note
          }}</ElDescriptionsItem>
        </ElDescriptions>
        <div class="admin-toolbar">
          <ElButton
            :disabled="
              !can('foundation.handoff.update') ||
              busy ||
              !!pendingReply ||
              !!pendingAction ||
              !!replyStorageError ||
              !!actionStorageError ||
              refreshRequired ||
              detail.ticket.status !== 'pending'
            "
            @click="accept"
            >领取工单</ElButton
          ><ElButton :disabled="busy" @click="refreshDetail">刷新状态</ElButton>
        </div>
        <p v-if="detail.ticket.status === 'pending'" role="status">
          请先领取工单，再回复或结束处理。
        </p>
        <p v-else-if="detail.ticket.status === 'assigned' && !canHandleTicket" role="status">
          此工单由其他坐席处理；请联系负责人或管理员。
        </p>
        <p
          v-else-if="detail.ticket.status === 'resolved' || detail.ticket.status === 'closed'"
          role="status"
        >
          此工单已结束，历史消息和解决说明保留，不再接受人工回复。
        </p>
        <ElButton v-if="detail.has_more" :disabled="busy" @click="older">加载较早消息</ElButton
        ><ElCard v-for="message in detail.messages" :key="message.message_id" style="margin: 12px 0"
          ><div class="admin-muted">
            {{
              message.human_author
                ? `人工坐席 · ${message.human_author}`
                : message.role === 'user'
                  ? '用户'
                  : '助手'
            }}
            · {{ formatDateTime(message.created_at) }}
          </div>
          <MarkdownContent :content="message.content" /></ElCard
        ><ElAlert
          v-for="reply in detail.replies.filter((r) => r.status !== 'committed')"
          :key="reply.command_id"
          :title="
            reply.status === 'accepted'
              ? '人工回复已受理，正在写入会话。'
              : '人工回复未写入会话，请刷新状态核对会话与处理权限。'
          "
          :type="reply.status === 'rejected' ? 'error' : 'info'"
        /><ElForm
          label-position="top"
          @submit.prevent="send"
          :disabled="busy"
          scroll-to-error
          @keydown.capture="guardFormEnter"
          ><ElFormItem label="人工回复"
            ><ElInput
              v-described-by="'handoff-reply-help'"
              aria-describedby="handoff-reply-help"
              v-model="replyText"
              type="textarea"
              maxlength="8192"
              :rows="4"
              :disabled="
                !can('foundation.handoff.update') ||
                busy ||
                !!pendingReply ||
                !!pendingAction ||
                !!replyStorageError ||
                !!actionStorageError ||
                refreshRequired ||
                !canHandleTicket
              "
            />
            <p id="handoff-reply-help" class="admin-field-help">
              最多 8192 个字符。Enter 用于换行，点击“发送回复”提交；提交期间不能关闭工单。
            </p></ElFormItem
          ><ElButton
            native-type="submit"
            type="primary"
            :loading="busy"
            :disabled="
              !can('foundation.handoff.update') ||
              !!pendingReply ||
              !!pendingAction ||
              !!replyStorageError ||
              !!actionStorageError ||
              refreshRequired ||
              !replyText.trim() ||
              !canHandleTicket
            "
            >发送回复</ElButton
          ><ElCollapse
            ><ElCollapseItem title="结束处理并标记已解决" name="resolve"
              ><ElFormItem label="解决说明" style="margin-top: 24px"
                ><ElInput
                  v-described-by="'handoff-resolution-help'"
                  aria-describedby="handoff-resolution-help"
                  v-model="resolution"
                  type="textarea"
                  :disabled="
                    !can('foundation.handoff.update') ||
                    busy ||
                    !!pendingReply ||
                    !!pendingAction ||
                    !!replyStorageError ||
                    !!actionStorageError ||
                    refreshRequired ||
                    !canHandleTicket
                  "
                />
                <p id="handoff-resolution-help" class="admin-field-help">
                  说明问题如何解决，标记后该工单不再接受人工回复。
                </p></ElFormItem
              ><ElButton
                :disabled="
                  !can('foundation.handoff.update') ||
                  busy ||
                  !!pendingReply ||
                  !!pendingAction ||
                  !!replyStorageError ||
                  !!actionStorageError ||
                  refreshRequired ||
                  !canHandleTicket
                "
                @click="resolve"
                >标记已解决</ElButton
              ></ElCollapseItem
            ></ElCollapse
          ></ElForm
        ></template
      ><template #footer
        ><ElButton @click="requestClose" :disabled="busy || !!pendingReply || !!pendingAction"
          >关闭</ElButton
        ></template
      ></ElDrawer
    ></AdminPage
  >
</template>
<script setup lang="ts">
import FeedbackNotice from '@skillforge/shared/feedback/FeedbackNotice.vue'
import { formatDateTime } from '@skillforge/shared/utils/datetime'
import { vDescribedBy } from '@skillforge/shared/directives/describedBy'

import FieldTip from '@skillforge/shared/components/FieldTip.vue'

import { confirm, message } from '@skillforge/shared/feedback'
import { guardFormEnter } from '@skillforge/shared/admin'
import { statusLabel } from '@skillforge/shared/admin'
import { computed, onMounted, onScopeDispose, ref, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../../stores/auth'
import {
  AdminPage,
  useResource,
  useTask,
  useDrawerClose,
  useUnsavedChanges
} from '@skillforge/shared/admin'
import { HttpClientError } from '@skillforge/shared/utils/http'
import MarkdownContent from '@skillforge/shared/components/MarkdownContent.vue'
import {
  api,
  getSessionId,
  type HandoffTicket,
  type HandoffDetail,
  type HandoffReply,
  type HandoffActionReceipt
} from '../../api'
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const can = (permission: string) => auth.user?.permissions.includes(permission) === true
const subject = () => JSON.stringify([auth.user?.tenant_id, auth.user?.sub])
const replyKey = (id: string, owner = subject()) =>
  `skillforge.handoff-reply.${JSON.stringify([owner, id])}`
const actionKey = (owner = subject()) => `skillforge.handoff-action.${owner}`
type PendingAction = {
  id: string
  commandId: string
  action: 'accept' | 'resolve'
  revision: number
  digest?: string
}
function readStoredAction(owner: string): PendingAction | undefined {
  const raw = sessionStorage.getItem(actionKey(owner))
  if (!raw) return
  const saved = JSON.parse(raw) as PendingAction
  if (
    !saved ||
    typeof saved.id !== 'string' ||
    !saved.id ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saved.commandId) ||
    !['accept', 'resolve'].includes(saved.action) ||
    !Number.isSafeInteger(saved.revision) ||
    saved.revision <= 0 ||
    (saved.action === 'resolve' && !/^[0-9a-f]{64}$/.test(saved.digest ?? ''))
  )
    throw Error('invalid')
  return saved
}
let disposed = false
onScopeDispose(() => {
  disposed = true
})
const status = ref(typeof route.query.status === 'string' ? route.query.status : 'pending'),
  appliedStatus = ref(status.value),
  {
    data,
    loading,
    error: loadError,
    reload
  } = useResource(async () => {
    const [tickets, statuses] = await Promise.all([
      api.handoff.list(status.value || undefined),
      api.handoff.statusOptions()
    ])
    return { ...tickets, statuses }
  })
const ticketStatusLabel = (value: string) =>
  data.value?.statuses.find((option) => option.value === value)?.label ?? statusLabel(value)
async function changeStatus(value = status.value) {
  status.value = value
  if (await reload()) {
    appliedStatus.value = status.value
    await router.replace({ query: { ...route.query, status: status.value } })
  } else status.value = appliedStatus.value
}
watch(
  () => route.query.status,
  (value) => {
    const next = typeof value === 'string' ? value : 'pending'
    if (next !== status.value) {
      status.value = next
      void changeStatus()
    }
  }
)
onMounted(() => {
  reload()
  const ticket = typeof route.query?.ticket_id === 'string' ? route.query.ticket_id : ''
  const session = typeof route.query?.session_id === 'string' ? route.query.session_id : ''
  let original = ''
  try {
    const saved = readStoredAction(subject())
    if (saved) {
      pendingAction.value = saved
      original = saved.id
    }
  } catch {
    actionStorageError.value = '无法读取原工单操作记录，请恢复浏览器存储后重新进入。'
  }
  if (can('foundation.handoff.read') && (original || ticket))
    void viewTicket(original || ticket, original ? '' : session, !!original)
})
const { busy, error, run } = useTask(),
  open = ref(false),
  detail = ref<HandoffDetail>(),
  replyText = ref(''),
  resolution = ref(''),
  refreshRequired = ref(false),
  pendingReply = ref<{
    id: string
    text?: string
    commandId: string
    revision: number
    digest: string
  }>(),
  recoveryText = ref(''),
  replyStorageError = ref(''),
  pendingAction = ref<PendingAction>(),
  actionRecoveryText = ref(''),
  actionStorageError = ref('')
let detailOwner: { subject: string; identity: number; session: string | null } | undefined
const canHandleTicket = computed(
  () =>
    detail.value?.ticket.status === 'assigned' &&
    (can('foundation.handoff.manage') || detail.value.ticket.assigned_to === auth.user?.sub)
)
useUnsavedChanges({
  dirty: () => open.value && !!(replyText.value || resolution.value),
  busy: () => busy.value || !!pendingReply.value || !!pendingAction.value
})
const { requestClose } = useDrawerClose({
  open: () => open.value,
  busy: () => busy.value || !!pendingReply.value || !!pendingAction.value,
  dirty: () => open.value && !!(replyText.value || resolution.value),
  close: () => {
    open.value = false
    pendingReply.value = undefined
    pendingAction.value = undefined
    if (route.query.ticket_id || route.query.session_id) {
      const query = { ...route.query }
      delete query.ticket_id
      delete query.session_id
      void router.replace({ query })
    }
  }
})
async function view(row: HandoffTicket) {
  return viewTicket(row.id)
}
async function viewTicket(id: string, expectedSession = '', recovering = false) {
  if (
    !can('foundation.handoff.read') ||
    pendingReply.value ||
    (pendingAction.value && (!recovering || pendingAction.value.id !== id))
  )
    return
  const owner = subject(),
    identity = auth.identityVersion,
    session = getSessionId()
  return await run(async () => {
    const value = await api.handoff.detail(id)
    if (
      disposed ||
      subject() !== owner ||
      auth.identityVersion !== identity ||
      getSessionId() !== session
    )
      return
    if (value.ticket.id !== id || (expectedSession && value.ticket.session_id !== expectedSession))
      throw Error('工单与原会话不匹配')
    detail.value = value
    detailOwner = { subject: owner, identity, session }
    replyStorageError.value = ''
    try {
      const raw = sessionStorage.getItem(replyKey(id))
      if (raw) {
        const stored = JSON.parse(raw) as {
          id: string
          commandId: string
          revision: number
          digest: string
        }
        if (
          stored.id !== id ||
          typeof stored.commandId !== 'string' ||
          !Number.isSafeInteger(stored.revision) ||
          !/^[0-9a-f]{64}$/.test(stored.digest)
        )
          throw Error('invalid')
        pendingReply.value = stored
      } else pendingReply.value = undefined
    } catch {
      replyStorageError.value = '无法读取原回复记录，请恢复浏览器存储后核对。'
    }
    actionStorageError.value = ''
    try {
      const stored = recovering ? pendingAction.value : readStoredAction(owner)
      if (stored && stored.id !== id) throw Error('invalid')
      pendingAction.value = stored
    } catch {
      actionStorageError.value = '无法读取原工单操作记录，请恢复浏览器存储后核对。'
    }
    replyText.value = ''
    recoveryText.value = ''
    actionRecoveryText.value = ''
    resolution.value = ''
    refreshRequired.value = false
    open.value = true
    if (
      (pendingReply.value && !replyStorageError.value) ||
      (pendingAction.value && !actionStorageError.value)
    )
      await readDetail()
    return detail.value
  })
}
async function claim(row: HandoffTicket) {
  if (!can('foundation.handoff.update')) return
  const current = await view(row)
  if (current?.ticket.id === row.id && current.ticket.status === 'pending') await accept()
}
async function refreshDetail() {
  await run(async () => {
    await readDetail()
    replyObservationFailed.value = false
  })
}
function mergeLatestDetail(
  current: HandoffDetail,
  latest: HandoffDetail
): HandoffDetail | undefined {
  if (!current.messages.length) return latest
  const messages = new Map(current.messages.map((item) => [item.message_id, item]))
  if (latest.has_more && !latest.messages.some((item) => messages.has(item.message_id))) return
  for (const item of latest.messages) messages.set(item.message_id, item)
  return {
    ...latest,
    messages: [...messages.values()],
    has_more: current.has_more,
    next_before_message_id: current.next_before_message_id
  }
}
async function readDetail() {
  const ticket = detail.value?.ticket
  if (!ticket) return
  const owner = subject(),
    identity = auth.identityVersion,
    session = getSessionId()
  const readLatest = async () => {
    const next = await api.handoff.detail(ticket.id)
    const current = detail.value
    if (
      disposed ||
      subject() !== owner ||
      auth.identityVersion !== identity ||
      getSessionId() !== session ||
      current?.ticket.id !== ticket.id
    )
      return false
    if (next.ticket.id !== ticket.id || next.ticket.session_id !== ticket.session_id)
      throw Error('工单与原会话不匹配')
    // 最新页出现缺口时，从新窗口重新分页。
    detail.value = mergeLatestDetail(current, next) ?? next
    return true
  }
  if (!(await readLatest())) return
  detailOwner = { subject: owner, identity, session }
  refreshRequired.value = false
  if (pendingAction.value) {
    const action = pendingAction.value
    const receipt = await api.handoff.actionReceipt(action.id, action.commandId)
    if (acceptActionReceipt(receipt, action, owner)) {
      refreshRequired.value = true
      if (!(await readLatest())) return
      refreshRequired.value = false
      await reload()
    }
  }
  const pending = pendingReply.value
  if (!pending) return
  try {
    await acceptReplyReceipt(
      await api.handoff.replyReceipt(pending.id, pending.commandId),
      pending,
      owner
    )
  } catch (cause) {
    if (cause instanceof HttpClientError && cause.status === 404) {
      cause.claimFeedback()
      message.warning('尚未查到原回复回执，结果仍未确认')
      return
    }
    throw cause
  }
}
async function older() {
  await run(async () => {
    const current = detail.value!
    const older = await api.handoff.detail(current.ticket.id, current.next_before_message_id)
    detail.value = { ...older, messages: [...older.messages, ...current.messages] }
  })
}
const replyObservationFailed = ref(false)
const replyPageVisible = ref(document.visibilityState === 'visible')
let replyTimer: ReturnType<typeof setTimeout> | undefined
let replyReading = false
let replyGeneration = 0
let observedTicket = ''
const observedReplies = new Set<string>()
function stopReplyObservation() {
  replyGeneration++
  if (replyTimer) clearTimeout(replyTimer)
  replyTimer = undefined
}
function scheduleReplyObservation() {
  const current = detail.value
  if (current?.ticket.id !== observedTicket) {
    observedReplies.clear()
    observedTicket = current?.ticket.id ?? ''
    replyObservationFailed.value = false
  }
  if (current)
    for (const reply of current.replies)
      if (reply.status === 'accepted') observedReplies.add(reply.command_id)
  const session = getSessionId()
  if (
    !current ||
    !open.value ||
    !replyPageVisible.value ||
    busy.value ||
    pendingReply.value ||
    pendingAction.value ||
    refreshRequired.value ||
    replyStorageError.value ||
    actionStorageError.value ||
    replyObservationFailed.value ||
    !can('foundation.handoff.read') ||
    !session ||
    detailOwner?.subject !== subject() ||
    detailOwner?.identity !== auth.identityVersion ||
    detailOwner?.session !== session ||
    !observedReplies.size ||
    replyReading ||
    replyTimer
  )
    return
  const owner = subject(),
    identity = auth.identityVersion,
    generation = replyGeneration
  const valid = () =>
    !disposed &&
    generation === replyGeneration &&
    open.value &&
    replyPageVisible.value &&
    !busy.value &&
    !pendingReply.value &&
    !pendingAction.value &&
    !refreshRequired.value &&
    can('foundation.handoff.read') &&
    subject() === owner &&
    auth.identityVersion === identity &&
    getSessionId() === session &&
    detail.value?.ticket.id === current.ticket.id
  replyTimer = setTimeout(async () => {
    replyTimer = undefined
    if (!valid()) return
    replyReading = true
    try {
      const next = await api.handoff.detail(current.ticket.id)
      if (!valid()) return
      if (
        next.ticket.id !== current.ticket.id ||
        next.ticket.session_id !== current.ticket.session_id ||
        next.ticket.revision < current.ticket.revision
      ) {
        replyObservationFailed.value = true
        return
      }
      const merged = mergeLatestDetail(current, next)
      if (!merged) {
        replyObservationFailed.value = true
        return
      }
      for (const id of observedReplies) {
        const reply = next.replies.find(
          (item) => item.command_id === id && item.ticket_id === current.ticket.id
        )
        if (
          reply?.status === 'rejected' ||
          (reply?.status === 'committed' &&
            reply.source_event_id &&
            merged.messages.some((item) => item.message_id === reply.source_event_id))
        )
          observedReplies.delete(id)
      }
      detail.value = merged
    } catch (cause) {
      if (cause instanceof HttpClientError) cause.claimFeedback()
      if (valid()) replyObservationFailed.value = true
    } finally {
      replyReading = false
      scheduleReplyObservation()
    }
  }, 5000)
}
function updateReplyVisibility() {
  replyPageVisible.value = document.visibilityState === 'visible'
}
document.addEventListener('visibilitychange', updateReplyVisibility)
watch(
  [
    open,
    busy,
    pendingReply,
    pendingAction,
    refreshRequired,
    replyStorageError,
    actionStorageError,
    replyPageVisible,
    () => auth.identityVersion,
    () => auth.sessionIdentity,
    () => can('foundation.handoff.read'),
    () => detail.value?.ticket.id
  ],
  () => {
    stopReplyObservation()
    scheduleReplyObservation()
  },
  { flush: 'sync' }
)
onScopeDispose(() => {
  stopReplyObservation()
  document.removeEventListener('visibilitychange', updateReplyVisibility)
})
function acceptActionReceipt(
  receipt: HandoffActionReceipt | null,
  pending: NonNullable<typeof pendingAction.value>,
  owner: string
) {
  if (
    !receipt ||
    receipt.command_id !== pending.commandId ||
    receipt.ticket_id !== pending.id ||
    receipt.action !== pending.action ||
    receipt.status !== (pending.action === 'accept' ? 'assigned' : 'resolved')
  )
    return false
  if (disposed || subject() !== owner || pendingAction.value?.commandId !== pending.commandId)
    return false
  try {
    sessionStorage.removeItem(actionKey(owner))
  } catch {
    actionStorageError.value = '无法清除原工单操作记录，请恢复浏览器存储后重新核对。'
    return false
  }
  pendingAction.value = undefined
  actionStorageError.value = ''
  if (pending.action === 'resolve') resolution.value = ''
  actionRecoveryText.value = ''
  message.success(pending.action === 'accept' ? '工单已领取' : '工单已标记解决')
  return true
}
function rejectAction(
  cause: unknown,
  pending: NonNullable<typeof pendingAction.value>,
  owner: string
) {
  if (
    !(cause instanceof HttpClientError) ||
    cause.code !== 'HANDOFF_ACTION_NOT_ACCEPTED' ||
    disposed ||
    subject() !== owner ||
    pendingAction.value?.commandId !== pending.commandId
  )
    return
  try {
    sessionStorage.removeItem(actionKey(owner))
    pendingAction.value = undefined
    actionStorageError.value = ''
    refreshRequired.value = true
  } catch {
    actionStorageError.value = '无法清除原工单操作记录，请恢复浏览器存储后重新核对。'
  }
}
async function beginAction(
  id: string,
  action: 'accept' | 'resolve',
  revision: number,
  note?: string
) {
  const owner = subject(),
    identity = auth.identityVersion
  const digest = action === 'resolve' ? await replyDigest(note!) : undefined
  if (
    disposed ||
    subject() !== owner ||
    auth.identityVersion !== identity ||
    !can('foundation.handoff.update')
  )
    return
  const command = { id, action, revision, digest, commandId: crypto.randomUUID() }
  try {
    sessionStorage.setItem(actionKey(owner), JSON.stringify(command))
  } catch {
    actionStorageError.value = '无法保存原工单操作记录，尚未发送请求。'
    throw Error(actionStorageError.value)
  }
  pendingAction.value = command
  return command
}
async function continueAction() {
  const pending = pendingAction.value,
    owner = subject(),
    identity = auth.identityVersion
  if (!pending || actionStorageError.value || !can('foundation.handoff.update')) return
  await run(async () => {
    const note =
      pending.action === 'resolve' ? resolution.value || actionRecoveryText.value : undefined
    if (pending.action === 'resolve' && (!note || (await replyDigest(note)) !== pending.digest))
      throw Error('输入的解决说明与原内容不一致，请核对后重试')
    if (
      !(await confirm({
        title: '继续原工单操作',
        confirmText: '继续原请求',
        content: '使用原命令和原修订继续；若原请求尚未受理，此操作会提交该请求。'
      }))
    )
      return
    if (
      disposed ||
      subject() !== owner ||
      auth.identityVersion !== identity ||
      !can('foundation.handoff.update') ||
      pendingAction.value?.commandId !== pending.commandId
    )
      return
    let receipt: HandoffActionReceipt
    try {
      receipt =
        pending.action === 'accept'
          ? await api.handoff.accept(pending.id, pending.revision, pending.commandId)
          : await api.handoff.resolve(pending.id, pending.revision, pending.commandId, note!)
    } catch (cause) {
      rejectAction(cause, pending, owner)
      throw cause
    }
    if (!acceptActionReceipt(receipt, pending, owner)) return
    refreshRequired.value = true
    await readDetail()
    await reload()
  })
}
async function accept() {
  if (
    !can('foundation.handoff.update') ||
    pendingReply.value ||
    pendingAction.value ||
    replyStorageError.value ||
    actionStorageError.value ||
    refreshRequired.value
  )
    return
  await run(async () => {
    const ticket = detail.value!.ticket
    const owner = subject()
    const action = await beginAction(ticket.id, 'accept', ticket.revision)
    if (!action) return
    let receipt: HandoffActionReceipt
    try {
      receipt = await api.handoff.accept(ticket.id, ticket.revision, action.commandId)
    } catch (cause) {
      rejectAction(cause, action, owner)
      throw cause
    }
    if (!acceptActionReceipt(receipt, action, owner)) return
    refreshRequired.value = true
    await readDetail()
    await reload()
  })
}
async function acceptReplyReceipt(
  receipt: HandoffReply,
  pending: NonNullable<typeof pendingReply.value>,
  owner: string
) {
  if (
    !receipt ||
    receipt.command_id !== pending.commandId ||
    receipt.ticket_id !== pending.id ||
    !['accepted', 'committed', 'rejected'].includes(receipt.status)
  ) {
    message.warning('原回复回执不匹配，结果仍未确认')
    return
  }
  if (disposed || subject() !== owner) return
  try {
    sessionStorage.removeItem(replyKey(pending.id, owner))
  } catch {
    replyStorageError.value = '无法清除原回复记录，请恢复浏览器存储后重新核对。'
    return
  }
  pendingReply.value = undefined
  replyStorageError.value = ''
  if (receipt.status === 'rejected')
    throw Error(receipt.error_code || '回复被拒绝，请检查内容后重新发送')
  replyText.value = ''
  recoveryText.value = ''
  message.success(
    receipt.status === 'committed' ? '人工回复已写入会话' : '人工回复已受理，尚待写入会话'
  )
}
async function replyDigest(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
async function send() {
  if (
    !can('foundation.handoff.update') ||
    !canHandleTicket.value ||
    pendingReply.value ||
    pendingAction.value ||
    replyStorageError.value ||
    actionStorageError.value ||
    refreshRequired.value
  )
    return
  await run(async () => {
    const ticket = detail.value!.ticket,
      owner = subject(),
      identity = auth.identityVersion,
      text = replyText.value.trim()
    if (!text) return
    if (text.length > 8192) throw Error('人工回复不能超过 8192 个字符')
    const digest = await replyDigest(text)
    if (
      disposed ||
      subject() !== owner ||
      auth.identityVersion !== identity ||
      !can('foundation.handoff.update')
    )
      return
    const pending = {
      id: ticket.id,
      text,
      digest,
      commandId: crypto.randomUUID(),
      revision: ticket.revision
    }
    try {
      sessionStorage.setItem(
        replyKey(ticket.id, owner),
        JSON.stringify({
          id: pending.id,
          commandId: pending.commandId,
          revision: pending.revision,
          digest: pending.digest
        })
      )
    } catch {
      replyStorageError.value = '无法保存原回复记录，未发送回复。'
      return
    }
    pendingReply.value = pending
    let result: HandoffReply
    try {
      result = await api.handoff.reply(ticket.id, ticket.revision, pending.commandId, text)
    } catch (cause) {
      if (
        !disposed &&
        subject() === owner &&
        pendingReply.value?.commandId === pending.commandId &&
        cause instanceof HttpClientError &&
        cause.code === 'HANDOFF_REPLY_NOT_ACCEPTED'
      ) {
        try {
          sessionStorage.removeItem(replyKey(ticket.id, owner))
          pendingReply.value = undefined
          refreshRequired.value = true
        } catch {
          replyStorageError.value = '无法清除原回复记录，请恢复浏览器存储后重新核对。'
        }
      }
      throw cause
    }
    await acceptReplyReceipt(result, pending, owner)
    if (disposed || subject() !== owner || pendingReply.value) return
    refreshRequired.value = true
    await readDetail()
  })
}
async function continueReply() {
  const pending = pendingReply.value,
    owner = subject(),
    identity = auth.identityVersion
  if (!pending || !can('foundation.handoff.update') || replyStorageError.value) return
  await run(async () => {
    const text = pending.text ?? recoveryText.value.trim()
    if (!text || (await replyDigest(text)) !== pending.digest)
      throw Error('输入的内容与原回复不一致，请核对后重试')
    if (
      !(await confirm({
        title: '继续原回复',
        confirmText: '继续原请求',
        content: '使用原命令、原修订和原正文继续；如果原回复尚未受理，此操作会提交该回复。'
      }))
    )
      return
    if (
      disposed ||
      subject() !== owner ||
      auth.identityVersion !== identity ||
      pendingReply.value?.commandId !== pending.commandId ||
      !can('foundation.handoff.update')
    )
      return
    let receipt: HandoffReply
    try {
      receipt = await api.handoff.reply(pending.id, pending.revision, pending.commandId, text)
    } catch (cause) {
      if (
        !disposed &&
        subject() === owner &&
        auth.identityVersion === identity &&
        pendingReply.value?.commandId === pending.commandId &&
        cause instanceof HttpClientError &&
        cause.code === 'HANDOFF_REPLY_NOT_ACCEPTED'
      ) {
        try {
          sessionStorage.removeItem(replyKey(pending.id, owner))
          pendingReply.value = undefined
          refreshRequired.value = true
        } catch {
          replyStorageError.value = '无法清除原回复记录，请恢复浏览器存储后重新核对。'
        }
      }
      throw cause
    }
    await acceptReplyReceipt(receipt, pending, owner)
    if (disposed || subject() !== owner || pendingReply.value) return
    refreshRequired.value = true
    await readDetail()
  })
}

async function resolve() {
  if (
    !can('foundation.handoff.update') ||
    !canHandleTicket.value ||
    pendingReply.value ||
    pendingAction.value ||
    replyStorageError.value ||
    actionStorageError.value ||
    refreshRequired.value
  )
    return
  await run(async () => {
    if (!resolution.value.trim()) throw Error('请填写解决说明')
    if (resolution.value.length > 2000) throw Error('解决说明不能超过 2000 个字符')
    const ticket = detail.value!.ticket
    const owner = subject()
    const identity = auth.identityVersion
    if (
      !(await confirm({
        title: '结束工单处理',
        confirmText: '标记已解决',
        content: '标记后，此工单不再接受人工回复，解决说明与历史消息将保留。确认结束处理？'
      }))
    )
      return
    if (
      disposed ||
      subject() !== owner ||
      auth.identityVersion !== identity ||
      detail.value?.ticket.id !== ticket.id
    )
      return
    const action = await beginAction(ticket.id, 'resolve', ticket.revision, resolution.value)
    if (!action) return
    let receipt: HandoffActionReceipt
    try {
      receipt = await api.handoff.resolve(
        ticket.id,
        ticket.revision,
        action.commandId,
        resolution.value
      )
    } catch (cause) {
      rejectAction(cause, action, owner)
      throw cause
    }
    if (!acceptActionReceipt(receipt, action, owner)) return
    refreshRequired.value = true
    await readDetail()
    await reload()
  })
}

const formTipId = useId()
</script>
