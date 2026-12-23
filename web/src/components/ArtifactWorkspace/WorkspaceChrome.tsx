import type { ComponentProps, PropsWithChildren, ReactElement, RefObject } from 'react';
import { Context, TextLink } from '../../v87/chat.jsx';
import { useMobileLayout } from '../mobile/MobileKonsta';

/** Preserve actual URLs, download attributes and disabled (href-less) snapshots. */
export function WorkspaceLink(props: ComponentProps<'a'>) {
  return props.href ? <TextLink {...props} /> : <a {...props} />;
}

/** Presentation-only card; the media element and its native controls remain the same. */
export function WorkspaceCard(props: ComponentProps<'div'>) {
  return <div {...props} />;
}

/** Preserve the real native field: ARIA, autofill, rows, cursor and keyboard events. */
export function WorkspaceCommandField({ children }: { children: ReactElement }) {
  return children;
}

export function WorkspaceMenu({
  trigger,
  children,
}: PropsWithChildren<{ trigger: RefObject<HTMLButtonElement | null> }>) {
  return useMobileLayout() ? (
    <Context target={trigger} className="workspace-ios-menu">
      <div className="workspace-menu">{children}</div>
    </Context>
  ) : (
    <div className="workspace-menu">{children}</div>
  );
}
