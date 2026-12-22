import type { MouseEvent, ReactNode } from 'react'

import { navigate } from './navigation'

interface Props {
  to: string
  className?: string
  label?: string
  onNavigate?: () => void
  children: ReactNode
}

export function Link({ to, className, label, onNavigate, children }: Props) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) {
      return
    }
    event.preventDefault()
    onNavigate?.()
    navigate(to)
  }
  return (
    <a href={to} className={className} aria-label={label} title={label} onClick={onClick}>
      {children}
    </a>
  )
}
