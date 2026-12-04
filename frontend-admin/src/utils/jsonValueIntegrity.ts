import { visit } from 'jsonc-parser'
import { losesNumericPrecision } from './testNumbers'

/** 检查已通过严格 JSON 语法校验的原文，避免对象键或数值在解析时静默改变。 */
export function assertJsonValueIntegrity(
  text: string,
  messages: { duplicateKey: string; numericPrecision: string }
) {
  const objects: Set<string>[] = []
  visit(text, {
    onObjectBegin() {
      objects.push(new Set())
    },
    onObjectEnd() {
      objects.pop()
    },
    onObjectProperty(key) {
      const keys = objects.at(-1)!
      if (keys.has(key)) throw Error(messages.duplicateKey)
      keys.add(key)
    },
    onLiteralValue(value: unknown, offset, length) {
      if (
        typeof value === 'number' &&
        losesNumericPrecision(text.slice(offset, offset + length), value)
      )
        throw Error(messages.numericPrecision)
    }
  })
}
