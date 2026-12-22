import type { ReactNode } from 'react'

import { Link } from '../Link'
import { reviewPath } from '../navigation'
import { useTabbedDisplay } from './displayMode'
import { requestStackOpening } from './stackOpening'

export function ReviewLink({ reviewId, className, children }: { reviewId: number; className?: string; children: ReactNode }) {
  const tabbed = useTabbedDisplay()
  if (tabbed) {
    return (
      <a href={reviewPath(reviewId)} className={className} target="_blank" rel="noopener">
        {children}
      </a>
    )
  }
  return (
    <Link to={reviewPath(reviewId)} className={className} onNavigate={() => { requestStackOpening(reviewId) }}>
      {children}
    </Link>
  )
}
