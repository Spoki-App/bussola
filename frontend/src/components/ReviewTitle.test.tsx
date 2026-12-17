import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { Review } from '../api/types'
import { ReviewTitle } from './ReviewTitle'

function review(state: string | null): Review {
  return {
    head_ref: 'feature',
    base_ref: 'main',
    pull_request: { number: 7, title: 'Fix', url: null, author: null, state, description: null, approval: null },
  } as Review
}

describe('ReviewTitle', () => {
  it('shows a merged pull request with the merged colors and a closed one with the removed colors', () => {
    const { unmount } = render(<ReviewTitle review={review('MERGED')} />)
    expect(screen.getByText('merged')).toHaveClass('badge', 'state-merged', 'pr-state')
    expect(screen.getByText('merged')).not.toHaveClass('state-removed')
    unmount()

    render(<ReviewTitle review={review('CLOSED')} />)
    expect(screen.getByText('closed')).toHaveClass('badge', 'state-removed', 'pr-state')
    expect(screen.getByText('closed')).not.toHaveClass('state-merged')
  })

  it.each(['OPEN', null])('shows no state for a pull request whose state is %j', (state) => {
    render(<ReviewTitle review={review(state)} />)
    expect(screen.queryByText(/merged|closed|open/i)).toBeNull()
  })
})
