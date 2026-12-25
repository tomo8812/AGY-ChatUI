import type { ComponentProps, PropsWithChildren, ReactNode } from 'react';
import {ChevronIcon,CloseIcon} from '../Icons';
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

/** One shared, actual header icon control; its hit area and icon size are consistent. */
export function HeaderIconButton({className='', ...props}:ComponentProps<'button'>) {
  return <button {...props} type="button" className={['header-icon-btn',className].filter(Boolean).join(' ')}/>;
}

type ScreenNavigationProps=Omit<ComponentProps<'button'>,'children'|'aria-label'> & {
  kind:'back'|'close';label?:string;
};
export function ScreenNavigationButton({kind,label, ...props}:ScreenNavigationProps) {
  return <HeaderIconButton {...props} aria-label={label??(kind==='back'?'戻る':'閉じる')}
    data-screen-navigation={kind} data-screen-back={kind==='back'?'':undefined}>
    {kind==='back'?<ChevronIcon dir="left" size={20}/>:<CloseIcon size={20}/>}
  </HeaderIconButton>;
}
export function ScreenBackButton(props:Omit<ScreenNavigationProps,'kind'> & {label:string}) {
  return <ScreenNavigationButton {...props} kind="back"/>;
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
