import type { SVGProps } from 'react'
import type { Kind } from './components'

const paths: Record<Kind, React.ReactNode> = {
  app: <><path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z" /><path d="M4 7.3 12 12l8-4.7M12 12v9.2" /></>,
  website: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5z" /></>,
  signin: <><rect x="5" y="10.5" width="14" height="10" rx="2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2.5" /></>,
  health: <path d="M3 12h4l2-5 4 10 2-5h6" />,
  port: <><rect x="4" y="8" width="16" height="10" rx="1.5" /><path d="M8 8V5h8v3M8 12v2M12 12v2M16 12v2" /></>,
  lb: <><circle cx="12" cy="5.5" r="2.5" /><circle cx="5" cy="18.5" r="2.5" /><circle cx="12" cy="18.5" r="2.5" /><circle cx="19" cy="18.5" r="2.5" /><path d="M12 8v8M11 8.5 6 16.3M13 8.5l5 7.8" /></>,
  forward: <><path d="M3 12h13" /><path d="m12 7 5 5-5 5" /><path d="M20 4v16" /></>,
  policy: <><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>,
  dns:<><path d="M4 6.5h4M4 12h4M4 17.5h4" /><path d="M11 6.5h9M11 12h9M11 17.5h6" /><circle cx="19.5" cy="17.5" r="1" /></>,
  postgres:<><ellipse cx="12" cy="5.5" rx="7" ry="2.8" /><path d="M5 5.5v13c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-13M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8" /></>,
  volume: <><rect x="3.5" y="6" width="17" height="12" rx="2" /><path d="M7 14.5h.01M10 14.5h7" /></>,
  backup: <><path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9a4 4 0 0 1 0 9.5" /><path d="M12 20.5V12M9 14.5l3-3 3 3" /></>,
  env: <><path d="M8 4H6.5A2.5 2.5 0 0 0 4 6.5V10l-1.5 2L4 14v3.5A2.5 2.5 0 0 0 6.5 20H8M16 4h1.5A2.5 2.5 0 0 1 20 6.5V10l1.5 2-1.5 2v3.5a2.5 2.5 0 0 1-2.5 2.5H16" /><path d="M9 12h6" /></>,
  secret: <><circle cx="8" cy="14" r="4" /><path d="m11 11 8-8M16 6l2.5 2.5M14 8l2 2" /></>,
  reload: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.8 3.8v3.5h-3.5" /><circle cx="12" cy="12" r="1.6" /></>,
  resources: <><rect x="6" y="6" width="12" height="12" rx="1.5" /><path d="M9 2.5V6M15 2.5V6M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5" /><rect x="9.5" y="9.5" width="5" height="5" /></>,
}

export function KindIcon({ kind, ...p }: { kind: Kind } & SVGProps<SVGSVGElement>) {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...p}>
      {paths[kind]}
    </svg>
  )
}
