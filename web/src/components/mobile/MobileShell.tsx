import { Button, Glass, Link, Navbar, Page, Preloader, Toolbar, ToolbarPane } from 'konsta/react';
import type { ComponentProps, PropsWithChildren, ReactNode } from 'react';
import { useMobileLayout } from './MobileKonsta';

// Keep the main host and its React subtree stable on a real viewport resize.
// Desktop outputs exactly the original <main class="main-pane">, with no Konsta classes.
function MainHost({ className, ...props }: ComponentProps<'main'>) {
  return <main {...props} className={useMobileLayout() ? className : 'main-pane'} />;
}
export function ChatPage({ children }: PropsWithChildren) {
  return <Page component={MainHost} className="main-pane">{children}</Page>;
}

export function ChatNavbar({ left, center, right }: { left: ReactNode; center: ReactNode; right: ReactNode }) {
  return useMobileLayout()
    ? <Navbar component="header" className="header-bar" left={left} title={center}
        centerTitle={false} titleClassName="agy-navbar-status" right={right} />
    : <header className="header-bar">{left}{center}{right}</header>;
}
export function ComposerPane({ children, className }: PropsWithChildren<{className?: string}>) {
  return useMobileLayout()
    ? <ToolbarPane className={className}>{children}</ToolbarPane>
    : className ? <div className={className}>{children}</div> : <>{children}</>;
}
export function ComposerToolbar({ children }: PropsWithChildren) {
  return useMobileLayout()
    ? <Toolbar top className="composer-toolbar" innerClassName="agy-composer-actions">{children}</Toolbar>
    : <div className="composer-toolbar">{children}</div>;
}

type ShellButtonProps = ComponentProps<'button'> & {
  mobileVariant?: 'primary' | 'secondary' | 'plain' | 'destructive';
  mobileClassName?: string;
  mobileSize?: 'small' | 'large';
};

/** Native button contract (ref, submit, focus, keyboard and ARIA) on both hosts.
 * Variant is supplied by the caller, never inferred from a label or CSS class. */
export function ShellButton({ mobileVariant = 'plain', mobileClassName, mobileSize, ...props }: ShellButtonProps) {
  return useMobileLayout()
    ? <Button {...props} inline rounded clear={mobileVariant === 'plain' || mobileVariant === 'destructive'}
        outline={mobileVariant === 'secondary'} small={mobileSize === 'small'} large={mobileSize === 'large'}
        data-mobile-variant={mobileVariant}
        className={mobileClassName ? [props.className, mobileClassName].filter(Boolean).join(' ') : props.className} />
    : <button {...props} />;
}
// Anchoring is owned by the keyboard/selection-aware caller. Share the same
// Glass surface that Konsta's iOS popover uses, without a second backdrop.
export function ShellPopoverSurface(props: ComponentProps<'div'>) {
  return useMobileLayout() ? <Glass highlight={false} {...props} /> : <div {...props} />;
}

export function ShellLink(props: ComponentProps<'a'>) {
  return useMobileLayout() ? <Link {...props} /> : <a {...props} />;
}

export function ComposerSpinner({ loading = false }: { loading?: boolean }) {
  const className = loading ? 'composer-loading' : '';
  return useMobileLayout()
    ? <Preloader className={'agy-send-preloader ' + className} aria-hidden="true" />
    : <span className={('owui-tool-spinner ' + className).trim()} aria-hidden="true" />;
}
