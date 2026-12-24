import type { ReactNode } from 'react'
import { Icon } from './Icons.tsx'
import type { IconName } from './Icons.tsx'

export function ToolButton({ icon, name, onClick, off = false, active, children }: {
  icon: IconName; name: string; onClick: () => void; off?: boolean; active?: boolean; children?: ReactNode
}) {
  return <button type="button" className="at-tool" title={name} aria-label={name} onClick={onClick} aria-pressed={active} disabled={off}>
    <Icon name={icon}/>{children}
  </button>
}
