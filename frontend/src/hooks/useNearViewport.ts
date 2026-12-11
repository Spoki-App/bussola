import { useCallback, useState } from 'react'

export const SHOW_MARGIN = '100% 0px'
export const KEEP_MARGIN = '300% 0px'

type Listener = (entry: IntersectionObserverEntry) => void

export interface NearViewport {
  near: boolean
  height: number | null
}

const SHOWN: NearViewport = { near: true, height: null }
const NOT_YET_SHOWN: NearViewport = { near: false, height: null }

const observers = new Map<string, { observer: IntersectionObserver; listeners: Map<Element, Listener> }>()

function canObserve(): boolean {
  return typeof IntersectionObserver !== 'undefined'
}

function observe(rootMargin: string, element: Element, listener: Listener): () => void {
  let shared = observers.get(rootMargin)
  if (!shared) {
    const listeners = new Map<Element, Listener>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          listeners.get(entry.target)?.(entry)
        }
      },
      { rootMargin },
    )
    shared = { observer, listeners }
    observers.set(rootMargin, shared)
  }
  const { observer, listeners } = shared
  listeners.set(element, listener)
  observer.observe(element)
  return () => {
    observer.unobserve(element)
    listeners.delete(element)
    if (listeners.size === 0) {
      observer.disconnect()
      observers.delete(rootMargin)
    }
  }
}

export function useNearViewport(): NearViewport & { ref: (element: Element | null) => (() => void) | undefined } {
  const [state, setState] = useState(() => (canObserve() ? NOT_YET_SHOWN : SHOWN))
  const ref = useCallback((element: Element | null) => {
    if (!element || !canObserve()) {
      return undefined
    }
    const stopShowing = observe(SHOW_MARGIN, element, (entry) => {
      if (entry.isIntersecting) {
        setState(SHOWN)
      }
    })
    const stopKeeping = observe(KEEP_MARGIN, element, (entry) => {
      if (!entry.isIntersecting) {
        setState((current) => (current.near ? { near: false, height: entry.boundingClientRect.height } : current))
      }
    })
    return () => {
      stopShowing()
      stopKeeping()
    }
  }, [])
  return { ...state, ref }
}
