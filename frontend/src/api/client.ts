import { INVALID_TOKEN_CODE, markSignedOut } from './session'

const API_BASE = '/api'

export class ApiError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(status: number, message: string, code: string | null = null) {
    super(message)
    this.status = status
    this.code = code
  }
}

function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  return body === undefined ? send<T>(method, path) : send<T>(method, path, 'application/json', JSON.stringify(body))
}

async function send<T>(method: string, path: string, contentType?: string, body?: BodyInit, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    credentials: 'same-origin',
    headers: contentType === undefined ? undefined : { 'Content-Type': contentType },
    body,
    ...(signal ? { signal } : {}),
  })
  if (!response.ok) {
    const error = await apiError(response)
    if (isSignedOut(error)) {
      markSignedOut()
    }
    throw error
  }
  return (await response.json()) as T
}

async function apiError(response: Response): Promise<ApiError> {
  try {
    const payload = (await response.json()) as { detail?: unknown; code?: unknown }
    return new ApiError(response.status, detailMessage(payload.detail) ?? fallbackMessage(response), typeof payload.code === 'string' ? payload.code : null)
  } catch {
    return new ApiError(response.status, fallbackMessage(response))
  }
}

function detailMessage(detail: unknown): string | null {
  if (typeof detail === 'string') {
    return detail
  }
  return Array.isArray(detail) ? detail.map((item: { msg?: string }) => item.msg ?? '').join('; ') : null
}

function fallbackMessage(response: Response): string {
  return `Request failed with status ${String(response.status)}`
}

export const getJson = <T>(path: string, signal?: AbortSignal) => send<T>('GET', path, undefined, undefined, signal)
export const postJson = <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {})
export const patchJson = <T>(path: string, body: unknown) => request<T>('PATCH', path, body)
export const putJson = <T>(path: string, body: unknown) => request<T>('PUT', path, body)
export const postFile = <T>(path: string, file: Blob) => send<T>('POST', path, file.type || 'application/octet-stream', file)
export const deleteJson = <T>(path: string) => request<T>('DELETE', path)

export function isSignedOut(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === INVALID_TOKEN_CODE
}

export function describeError(error: unknown): string {
  if (isSignedOut(error)) {
    return 'This window is signed out of bussola. Open it again with the link printed by `bussola serve`, or run `bussola open-link bussola://` in a terminal.'
  }
  return error instanceof Error ? error.message : 'Unexpected error'
}
