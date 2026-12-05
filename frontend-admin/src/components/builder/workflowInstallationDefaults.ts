import type { CapabilityRequirementOption } from '@skillforge/shared/capabilities/types'
import type { CapabilityDeployment, CapabilityVersion } from '../../api'

export type WorkflowInstallationVersion = Pick<
  CapabilityVersion,
  'id' | 'definitionId' | 'capabilityType' | 'versionKey' | 'name' | 'descriptor'
>

export function toolInstallationVersions(
  options: CapabilityRequirementOption[],
  capabilityKey: string,
  constraint: string,
  matches: (constraint: string, version: string) => boolean
): WorkflowInstallationVersion[] {
  return options
    .filter((item) => item.capabilityKey === capabilityKey && matches(constraint, item.versionKey))
    .map((item) => ({
      id: item.versionId,
      definitionId: item.id,
      capabilityType: 'TOOL',
      versionKey: item.versionKey,
      name: item.versionName,
      descriptor: {}
    }))
}

export function toolInstallationDeployments(
  definitionId: string | undefined,
  deployments: CapabilityDeployment[]
) {
  if (!definitionId) return []
  return deployments.filter(
    (item) =>
      item.toolDefinitionId === definitionId &&
      (item.providerType === 'MCP' || item.providerType === 'PLATFORM')
  )
}

export function uniqueToolDeployment(
  definitionId: string | undefined,
  deployments: CapabilityDeployment[]
) {
  const matches = toolInstallationDeployments(definitionId, deployments)
  return matches.length === 1 ? matches[0]!.deploymentKey : undefined
}

export function defaultInstallationSlots<
  T extends { required?: boolean; type: string; versionId?: string; deploymentKey?: string }
>(
  slots: T[],
  candidates: (slot: T) => WorkflowInstallationVersion[],
  deployments: CapabilityDeployment[]
): T[] {
  return slots.map((slot) => {
    const versions = candidates(slot)
    if (slot.versionId && slot.type === 'tool' && !slot.deploymentKey) {
      const selected = versions.find((version) => version.id === slot.versionId)
      const deploymentKey = selected && uniqueToolDeployment(selected.definitionId, deployments)
      return deploymentKey ? { ...slot, deploymentKey } : slot
    }
    if (slot.required === false || slot.versionId || versions.length !== 1) return slot
    const version = versions[0]!
    return {
      ...slot,
      versionId: version.id,
      deploymentKey:
        slot.type === 'tool' ? uniqueToolDeployment(version.definitionId, deployments) : undefined
    }
  })
}
