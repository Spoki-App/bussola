import { describe, expect, it } from 'vitest'

import type { PublishOutcome, SyncResult } from '../api/types'
import { autoReceivedMessage, receivedMessage, syncMessage } from './sync'

const revision = { id: 2, number: 2, head_sha: 'b', base_sha: 'a', merge_base_sha: 'a', created_at: '2026-10-28T10:00:00Z' }

function result(overrides: Partial<SyncResult> = {}): SyncResult {
  return { refresh: { revision, created: false, warning: null }, published: null, publish_error: null, unsent_comments: 0, marked_viewed: [], not_viewed: {}, viewed_error: null, ...overrides }
}

function outcome(status: PublishOutcome['status']): PublishOutcome {
  return { comment_ids: ['c'], status, detail: 'Review comment', url: null }
}

describe('receivedMessage', () => {
  it('says what arrived and that nothing was sent', () => {
    expect(receivedMessage({ revision, created: true, warning: null })).toBe('New commits found: revision 2 recorded. Your comments were not sent.')
    expect(receivedMessage({ revision, created: false, warning: 'Could not fetch.' })).toBe('No new commits. Could not fetch. Your comments were not sent.')
  })
})

describe('autoReceivedMessage', () => {
  it('says auto-sync brought the commits in and what still waits for Sync', () => {
    expect(autoReceivedMessage({ revision, created: true, warning: null }, 0)).toBe('Auto-sync brought in the new commits. New commits found: revision 2 recorded.')
    expect(autoReceivedMessage({ revision, created: true, warning: null }, 1)).toBe(
      'Auto-sync brought in the new commits. New commits found: revision 2 recorded. 1 comment not sent yet: press Sync to send it.',
    )
    expect(autoReceivedMessage({ revision, created: true, warning: 'Could not fetch the base.' }, 3)).toBe(
      'Auto-sync brought in the new commits. New commits found: revision 2 recorded. Could not fetch the base. 3 comments not sent yet: press Sync to send them.',
    )
  })
})

describe('syncMessage', () => {
  it('reports new commits and sent comments', () => {
    const published = { review_url: 'https://github.com/acme/widgets/pull/7#r1', outcomes: [outcome('published'), outcome('updated'), outcome('failed')], stopped: null }

    expect(syncMessage(result({ refresh: { revision, created: true, warning: null }, published }))).toBe(
      'New commits found: revision 2 recorded. Sent 2 comments to GitHub.',
    )
  })

  it('explains why comments were not sent', () => {
    expect(syncMessage(result({ publish_error: 'Push the branch first.' }))).toBe('No new commits. Comments not sent: Push the branch first.')
  })

  it('says how many comments are left to send when GitHub stopped the sync', () => {
    const published = { review_url: null, outcomes: [outcome('published')], stopped: 'GitHub is limiting how fast comments can be created. Try again in about 2 minutes.' }

    expect(syncMessage(result({ published, unsent_comments: 4 }))).toBe(
      'No new commits. Sent 1 comment to GitHub. 4 comments not sent yet and kept for later: GitHub is limiting how fast comments can be created. Try again in about 2 minutes. Press Sync to send them.',
    )
  })

  it('reports files marked as viewed', () => {
    expect(syncMessage(result({ marked_viewed: ['a.py', 'b.py'], not_viewed: { 'c.py': 'Not changed in the pull request' } }))).toBe(
      'No new commits. Marked 2 approved files as viewed on GitHub.',
    )
  })

  it('explains why no file was marked as viewed', () => {
    expect(syncMessage(result({ viewed_error: 'The pull request head (a) differs from the reviewed head (b).' }))).toBe(
      'No new commits. Files not marked as viewed: The pull request head (a) differs from the reviewed head (b).',
    )
  })
})
