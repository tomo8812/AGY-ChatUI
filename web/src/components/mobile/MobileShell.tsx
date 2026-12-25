import type { ComponentProps, PropsWithChildren, ReactNode } from 'react';
import {ChevronIcon} from '../Icons';
import {
  Action,
  Header,
  LoadingIndicator,
  Plain,
  TextLink,
} from '../../v87/chat.jsx';

export function ChatPage({ children }: PropsWithChildren) {
  return <main className="main-pane">{children}</main>;
}

export function ChatNavbar({ left, center, right }: { left: ReactNode; center: ReactNode; right: ReactNode }) {
  return (
    <Header
      component="header"
      className="header-bar"
      left={left}
      title={center}
      right={right}
    />
  );
}

export function ComposerPane({ children, className }: PropsWithChildren<{ className?: string }>) {
  return className ? <Plain className={className}>{children}</Plain> : <>{children}</>;
}

export function ComposerToolbar({ children }: PropsWithChildren) {
  return <Plain className="composer-toolbar">{children}</Plain>;
}

type ShellButtonProps = ComponentProps<'button'> & {
  mobileVariant?: 'primary' | 'secondary' | 'plain' | 'destructive';
  mobileClassName?: string;
  mobileSize?: 'small' | 'large';
  loading?: boolean;
};

export function ShellButton({
  mobileVariant = 'plain',
  mobileClassName,
  mobileSize,
  ...props
}: ShellButtonProps) {
  return (
    <Action
      {...props}
      mobileVariant={mobileVariant}
      mobileClassName={mobileClassName}
      mobileSize={mobileSize}
    />
  );
}

/** A route's one-step back affordance, independent of close/dismiss actions. */
export function ScreenBackButton({label,iconSize=19,...props}:Omit<ShellButtonProps,'children'|'aria-label'> & {label:string;iconSize?:number}) {
  return <ShellButton {...props} type="button" aria-label={label} data-screen-back=""><ChevronIcon dir="left" size={iconSize}/></ShellButton>;
}

export function ShellPopoverSurface(props: ComponentProps<'div'>) {
  return <Plain {...props} />;
}

export function ShellLink(props: ComponentProps<'a'>) {
  return <TextLink {...props} />;
}

export function ComposerSpinner({ loading = false }: { loading?: boolean }) {
  return <LoadingIndicator className={loading ? 'composer-loading' : undefined} />;
}
