import { ChevronRight, Loader2, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';

interface CardProps {
  icon: LucideIcon;
  title: string;
  action: string;
  children: ReactNode;
  onClick(): void;
  pending?: boolean;
  disabled?: boolean;
  hint?: string;
  dialog?: boolean;
}

export function SettingsCard({ icon: Icon, title, action, children, onClick, pending, disabled, hint, dialog }: CardProps) {
  const description = useId();
  return <button type="button" className="settings-card" onClick={onClick} disabled={pending || disabled}
    aria-label={title} aria-describedby={description} aria-haspopup={dialog ? 'dialog' : undefined} aria-busy={pending} title={hint}>
    <span className="settings-icon"><Icon size={23} strokeWidth={1.85} aria-hidden="true"/></span>
    <span className="settings-copy">
      <strong>{title}</strong>
      <span id={description} className="settings-summary" title={typeof children === 'string' ? children : undefined}>{children}</span>
    </span>
    <span className="settings-action">{action}{pending ? <Loader2 className="spin" size={16}/> : <ChevronRight size={16}/>}</span>
  </button>;
}
