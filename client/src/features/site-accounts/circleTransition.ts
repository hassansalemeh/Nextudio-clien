import type { NavigateFunction } from 'react-router-dom'
import './circleTransition.css'

// Changes page with a circle: 'open' grows the new page out of the point that was clicked, 'close'
// shrinks the current page back into it. Uses the browser's View Transitions; a browser without them
// simply changes page with no animation.
export function circleNavigate(navigate: NavigateFunction, to: string, origin: { x: number; y: number }, direction: 'open' | 'close') {
  if (typeof document.startViewTransition !== 'function') {
    navigate(to)
    return
  }
  const root = document.documentElement
  // far enough to reach the corner of the screen that is furthest from the click
  const radius = Math.hypot(Math.max(origin.x, window.innerWidth - origin.x), Math.max(origin.y, window.innerHeight - origin.y))
  root.style.setProperty('--circle-x', `${origin.x}px`)
  root.style.setProperty('--circle-y', `${origin.y}px`)
  root.style.setProperty('--circle-r', `${radius}px`)
  const className = direction === 'open' ? 'circle-open' : 'circle-close'
  root.classList.add(className)
  // flushSync: the new page must be on screen before the browser takes its "after" picture
  const transition = document.startViewTransition(() => navigate(to, { flushSync: true }))
  transition.finished.finally(() => root.classList.remove(className))
}
