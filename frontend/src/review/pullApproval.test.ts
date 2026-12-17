import { describe, expect, it } from 'vitest'

import type { PullApproval, ReviewPullRequest } from '../api/types'
import { pullApproval } from './pullApproval'

function pull(state: string | null, approval: PullApproval | null): { pull_request: ReviewPullRequest } {
  return { pull_request: { number: 7, title: 'Fix', url: null, author: null, state, description: null, approval } }
}

describe('pullApproval', () => {
  it('is shown only while the pull request is open', () => {
    expect(pullApproval(pull('OPEN', 'approved'))).toBe('approved')
    expect(pullApproval(pull(null, 'changes_requested'))).toBe('changes_requested')
    expect(pullApproval(pull('MERGED', 'approved'))).toBeNull()
    expect(pullApproval(pull('CLOSED', 'changes_requested'))).toBeNull()
    expect(pullApproval(pull('OPEN', null))).toBeNull()
    expect(pullApproval({ pull_request: null })).toBeNull()
  })
})
