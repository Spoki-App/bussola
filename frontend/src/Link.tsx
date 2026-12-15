import type { MouseEvent, ReactNode } from 'react'

import { navigate } from './navigation'

export function Link({ to, className, label, children }: { to: string; className?: string; label?: string; children: ReactNode }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) {
      return
    }
    event.preventDefault()
    navigate(to)
  }
  return (
    <a href={to} className={className} aria-label={label} title={label} onClick={onClick}>
      {children}
    </a>
  )
}
