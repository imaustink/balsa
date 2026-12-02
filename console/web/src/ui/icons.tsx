import type { SVGProps } from 'react'

const I = (d: React.ReactNode) => (p: SVGProps<SVGSVGElement>) => (
  <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...p}>{d}</svg>
)

export const IconGrid = I(<><path d="M12 3 21 8 12 13 3 8z" /><path d="M3 12.5 12 17.5 21 12.5" /><path d="M3 17 12 22 21 17" /></>)
export const IconApps = I(<><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M17.5 14v7M14 17.5h7" /></>)
export const IconForge = I(<><path d="M12 2 20 6.5v9L12 20l-8-4.5v-9z" /><path d="M12 8v6M9 11h6" /></>)
export const IconStaged = I(<><circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="12" r="2.5" /><path d="M6 8.5v7M8.3 6.8C13 8 15.5 9 15.6 10.6" /></>)
export const IconSearch = I(<><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>)
export const IconClose = I(<path d="M6 6l12 12M18 6 6 18" />)
export const IconExternal = I(<><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>)
export const IconPlus = I(<path d="M12 5v14M5 12h14" />)
export const IconTrash = I(<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>)
export const IconEdit = I(<><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>)
export const IconPort = I(<><rect x="4" y="8" width="16" height="10" rx="1.5" /><path d="M8 8V5h8v3M8 12v2M12 12v2M16 12v2" /></>)
export const IconWarn = I(<><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17.5v.5" /></>)
export const IconGit = I(<><circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="8" r="2.5" /><path d="M6 8.5v7M18 10.5c0 4-6 3-11 5.5" /></>)
export const IconBolt = I(<path d="M13 2 4 14h7l-1 8 9-12h-7z" />)
export const IconDNS = I(<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5z" /></>)
export const IconShield = I(<><path d="M12 3 4.5 6v5.5c0 4.6 3.1 8 7.5 9.5 4.4-1.5 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2.2 2.2L15.5 10" /></>)
export const IconNetwork = I(<><rect x="9" y="3" width="6" height="5" rx="1" /><rect x="3" y="16" width="6" height="5" rx="1" /><rect x="15" y="16" width="6" height="5" rx="1" /><path d="M12 8v4M6 16v-4h12v4" /></>)
