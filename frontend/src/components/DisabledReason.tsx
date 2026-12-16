import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

const GAP = 6
const MARGIN = 8

interface Props {
  label: string
  reason: string
  children: (reasonId: string) => ReactNode
}

export function DisabledReason({ label, reason, children }: Props) {
  const reasonId = useId()
  const anchor = useRef<HTMLSpanElement>(null)
  const note = useRef<HTMLSpanElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const open = !dismissed && (pinned || hovered || focused)

  useLayoutEffect(() => {
    const shown = note.current
    if (!open || !shown) {
      return
    }
    const place = () => {
      const box = anchor.current?.getBoundingClientRect()
      if (!box) {
        return
      }
      const width = shown.offsetWidth
      const height = shown.offsetHeight
      const left = Math.max(MARGIN, Math.min(box.right - width, window.innerWidth - width - MARGIN))
      const below = box.bottom + GAP
      const top = below + height > window.innerHeight - MARGIN ? Math.max(MARGIN, box.top - GAP - height) : below
      shown.style.left = `${String(left)}px`
      shown.style.top = `${String(top)}px`
    }
    shown.showPopover()
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      if (shown.isConnected) {
        shown.hidePopover()
      }
    }
  }, [open, reason])

  const close = () => {
    setPinned(false)
    setDismissed(true)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation()
      close()
    }
  }

  return (
    <span
      ref={anchor}
      className="disabled-reason"
      onMouseEnter={() => { setHovered(true) }}
      onMouseLeave={() => {
        setHovered(false)
        setDismissed(false)
      }}
    >
      {children(reasonId)}
      <button
        type="button"
        className="disabled-reason-marker"
        aria-label={`Why ${label} is unavailable`}
        aria-describedby={reasonId}
        aria-expanded={open}
        onFocus={() => { setFocused(true) }}
        onBlur={() => {
          setFocused(false)
          setPinned(false)
          setDismissed(false)
        }}
        onClick={(event) => {
          event.stopPropagation()
          if (pinned) {
            close()
          } else {
            setPinned(true)
            setDismissed(false)
          }
        }}
        onKeyDown={onKeyDown}
      >
        <span aria-hidden="true">!</span>
      </button>
      <span ref={note} id={reasonId} role="tooltip" popover="manual" className="disabled-reason-text" hidden={!open}>
        {reason}
      </span>
    </span>
  )
}
