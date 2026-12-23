import { Card, Link, ListInput, Popover } from 'konsta/react';
import type { ComponentProps, PropsWithChildren, ReactElement, RefObject } from 'react';
import { useMobileLayout } from '../mobile/MobileKonsta';

/** Preserve actual URLs, download attributes and disabled (href-less) snapshots. */
export function WorkspaceLink(props: ComponentProps<'a'>) {
  return useMobileLayout() && props.href ? <Link {...props} /> : <a {...props} />;
}

function CardHost({ 'data-desktop-class': desktop, className, ...rest }: ComponentProps<'div'> & {
  'data-desktop-class': string;
}) {
  return <div {...rest} className={useMobileLayout() ? className : desktop} />;
}

/** These are presentation-only cards; the media element and its native controls remain the same. */
export function WorkspaceCard(props: ComponentProps<'div'>) {
  return <Card component={CardHost} contentWrap={false} data-desktop-class={props.className} {...props} />;
}

/** Preserve the real native field: ARIA, autofill, rows, cursor and keyboard events
 * belong to this exact input. Konsta provides its mobile command-row frame. */
export function WorkspaceCommandField({children}: {children: ReactElement}) {
  return useMobileLayout()
    ? <ListInput component="div" className="workspace-ios-field" input={children} />
    : children;
}

export function WorkspaceMenu({trigger, children}: PropsWithChildren<{trigger: RefObject<HTMLButtonElement | null>}>) {
  return useMobileLayout()
    ? <Popover opened target={trigger} backdrop={false} className="workspace-ios-menu">
        <div className="workspace-menu">{children}</div>
      </Popover>
    : <div className="workspace-menu">{children}</div>;
}
