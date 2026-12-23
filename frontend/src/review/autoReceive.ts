import { isRecord, readStoredJson, writeStored } from '../settings/storage'

export const AUTO_RECEIVE_GAP_MS = 30 * 1000
export const AUTO_RECEIVE_RETRY_MS = 60 * 1000
export const AUTO_RECEIVE_MAX_RETRY_MS = 30 * 60 * 1000
export const AUTO_RECEIVE_LEASE_MS = 5 * 60 * 1000
export const AUTO_RECEIVE_DONE_MS = 60 * 1000
export const AUTO_RECEIVE_CHANNEL = 'bussola.autoSync'

interface Attempt {
  headSha: string
  failures: number
  nextAt: number
}

export interface AutoReceiveGate {
  waitMs: (reviewId: number, headSha: string, now: number) => number
  started: (reviewId: number, headSha: string, now: number) => void
  failed: (reviewId: number, headSha: string, now: number) => void
  reset: () => void
}

export function retryDelay(failures: number): number {
  return Math.min(AUTO_RECEIVE_RETRY_MS * 2 ** Math.max(failures - 1, 0), AUTO_RECEIVE_MAX_RETRY_MS)
}

export function createAutoReceiveGate(): AutoReceiveGate {
  const attempts = new Map<number, Attempt>()
  const failuresFor = (reviewId: number, headSha: string) => {
    const attempt = attempts.get(reviewId)
    return attempt?.headSha === headSha ? attempt.failures : 0
  }
  return {
    waitMs: (reviewId, headSha, now) => {
      const attempt = attempts.get(reviewId)
      return attempt?.headSha === headSha ? Math.max(attempt.nextAt - now, 0) : 0
    },
    started: (reviewId, headSha, now) => {
      attempts.set(reviewId, { headSha, failures: failuresFor(reviewId, headSha), nextAt: now + AUTO_RECEIVE_GAP_MS })
    },
    failed: (reviewId, headSha, now) => {
      const failures = failuresFor(reviewId, headSha) + 1
      attempts.set(reviewId, { headSha, failures, nextAt: now + retryDelay(failures) })
    },
    reset: () => { attempts.clear() },
  }
}

export const autoReceiveGate = createAutoReceiveGate()

interface Lease {
  owner: string
  headSha: string
  until: number
  done: boolean
}

export const leaseKey = (reviewId: number) => `bussola.autoSync.lease.${String(reviewId)}`

function readLease(reviewId: number): Lease | null {
  const value = readStoredJson(leaseKey(reviewId))
  return isRecord(value) && typeof value.owner === 'string' && typeof value.headSha === 'string' && typeof value.until === 'number' && typeof value.done === 'boolean'
    ? { owner: value.owner, headSha: value.headSha, until: value.until, done: value.done }
    : null
}

function writeLease(reviewId: number, lease: Lease): void {
  writeStored(leaseKey(reviewId), JSON.stringify(lease))
}

export function leaseWaitMs(reviewId: number, headSha: string, owner: string, now: number): number {
  const lease = readLease(reviewId)
  if (lease === null || lease.owner === owner || lease.until <= now || (lease.done && lease.headSha !== headSha)) {
    return 0
  }
  return lease.until - now
}

export function claimLease(reviewId: number, headSha: string, owner: string, now: number): boolean {
  if (leaseWaitMs(reviewId, headSha, owner, now) > 0) {
    return false
  }
  writeLease(reviewId, { owner, headSha, until: now + AUTO_RECEIVE_LEASE_MS, done: false })
  return readLease(reviewId)?.owner === owner
}

export function finishLease(reviewId: number, headSha: string, owner: string, now: number): void {
  if (readLease(reviewId)?.owner === owner) {
    writeLease(reviewId, { owner, headSha, until: now + AUTO_RECEIVE_DONE_MS, done: true })
  }
}

export function holdLease(reviewId: number, headSha: string, owner: string): () => void {
  const hold = () => { claimLease(reviewId, headSha, owner, Date.now()) }
  hold()
  const timer = setInterval(hold, AUTO_RECEIVE_LEASE_MS / 2)
  return () => {
    clearInterval(timer)
    const lease = readLease(reviewId)
    if (lease?.owner === owner && !lease.done) {
      writeLease(reviewId, { ...lease, until: Date.now() })
    }
  }
}

export interface ReceivedNotice {
  reviewId: number
  source: string
}

export function parseReceivedNotice(data: unknown): ReceivedNotice | null {
  return isRecord(data) && typeof data.reviewId === 'number' && typeof data.source === 'string' ? { reviewId: data.reviewId, source: data.source } : null
}

export function announceReceived(notice: ReceivedNotice): void {
  if (!('BroadcastChannel' in window)) {
    return
  }
  const channel = new BroadcastChannel(AUTO_RECEIVE_CHANNEL)
  channel.postMessage(notice)
  channel.close()
}

export function followReceived(onReceived: (notice: ReceivedNotice) => void): () => void {
  if (!('BroadcastChannel' in window)) {
    return () => undefined
  }
  const channel = new BroadcastChannel(AUTO_RECEIVE_CHANNEL)
  channel.onmessage = (event: MessageEvent) => {
    const notice = parseReceivedNotice(event.data)
    if (notice) {
      onReceived(notice)
    }
  }
  return () => { channel.close() }
}
