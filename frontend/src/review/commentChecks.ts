import { createContext } from 'react'

import type { CommentCheck, CommentVerdict } from '../api/types'

export const VERDICT_LABELS: Record<CommentVerdict, string> = {
  relevant: 'Still relevant',
  addressed: 'Addressed',
  unclear: 'Unclear',
}

export const CommentChecksContext = createContext<ReadonlyMap<string, CommentCheck>>(new Map())
