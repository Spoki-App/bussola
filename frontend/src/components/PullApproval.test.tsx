import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PullApprovalBadge } from './PullApproval'

describe('PullApprovalBadge', () => {
  it.each([
    ['approved', 'Approved'],
    ['changes_requested', 'Changes requested'],
  ] as const)('says %s in words', (approval, text) => {
    render(<PullApprovalBadge approval={approval} />)

    expect(screen.getByText(text)).toHaveClass('badge', approval)
  })
})
