function decimalIdentity(literal: string): string {
  const [mantissa, exponent = '0'] = literal.toLowerCase().split('e')
  const [integer, fraction = ''] = mantissa!.replace(/^-/, '').split('.')
  const digits = (integer + fraction).replace(/^0+/, '')
  if (!digits) return '0'
  const significant = digits.replace(/0+$/, '')
  const scale = Number(exponent) - fraction.length + digits.length - significant.length
  return `${literal.startsWith('-') ? '-' : ''}${significant}e${scale}`
}

export function losesNumericPrecision(literal: string, number: number) {
  return (
    !Number.isFinite(number) ||
    (Number.isInteger(number) && !Number.isSafeInteger(number)) ||
    decimalIdentity(literal) !== decimalIdentity(JSON.stringify(number))
  )
}

export function parseTestNumber(literal: string, label: string) {
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(literal))
    throw Error(`${label}必须是有效数值`)
  const number = Number(literal)
  if (losesNumericPrecision(literal, number))
    throw Error(`${label}无法精确提交，请检查数值精度和范围`)
  return number
}
