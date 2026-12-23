/** 把前端运行时异常收敛成面向用户的中文提示；业务错误（接口返回的中文提示）原样保留。 */

const RUNTIME_MESSAGE =
  /cannot (?:read|set|destructure) propert|is not a function|is not iterable|is not a constructor|is not defined|(?:undefined|null) is not|unexpected (?:token|end of)|maximum call stack|reading '[^']*'|of (?:undefined|null)\b/i
const NETWORK_MESSAGE = /failed to fetch|networkerror|load failed|network request failed|err_network/i

export interface FriendlyError {
  /** 展示给用户的中文提示。 */
  message: string
  /** 原始技术信息，仅在折叠详情中提供给排查使用；业务错误为空。 */
  detail: string
  /** 是否为前端运行时异常（TypeError / ReferenceError 等）。 */
  runtime: boolean
}

function rawMessage(error: unknown) {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : ''
}

export function isRuntimeFault(error: unknown) {
  if (
    error instanceof ReferenceError ||
    error instanceof RangeError ||
    error instanceof SyntaxError ||
    error instanceof EvalError ||
    error instanceof URIError
  )
    return true
  const raw = rawMessage(error)
  if (NETWORK_MESSAGE.test(raw)) return false
  return error instanceof TypeError || RUNTIME_MESSAGE.test(raw)
}

export function describeError(error: unknown, fallback: string): FriendlyError {
  const raw = rawMessage(error).trim()
  if (NETWORK_MESSAGE.test(raw)) {
    return { message: '网络连接异常，请检查网络后重试', detail: raw, runtime: false }
  }
  if (isRuntimeFault(error)) return { message: fallback, detail: raw, runtime: true }
  return { message: raw || fallback, detail: '', runtime: false }
}

export function friendlyErrorMessage(error: unknown, fallback: string) {
  return describeError(error, fallback).message
}
