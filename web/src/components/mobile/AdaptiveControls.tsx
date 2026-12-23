import React from 'react';
import { Button, Segmented, SegmentedButton } from 'konsta/react';
import { useMobileLayout } from './MobileKonsta';
import './account-workspace.css';

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement>;

/** Keep the original desktop element, while passing its native events and semantics through on both layouts. */
export function AdaptiveAction({ intent = 'secondary', className, ...props }: ButtonProps & {
  intent?: 'primary' | 'secondary' | 'plain' | 'destructive';
}) {
  return useMobileLayout()
    ? <Button {...props} inline rounded outline={intent === 'secondary'} clear={intent === 'plain' || intent === 'destructive'}
        data-intent={intent} className="agy-settings-action" />
    : <button className={className} {...props} />;
}

export function AdaptiveSegments({ children, className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return useMobileLayout()
    ? <Segmented {...props} strong rounded className="agy-settings-segments">{children}</Segmented>
    : <div className={className} {...props}>{children}</div>;
}

export function AdaptiveSegment({ active, className, ...props }: ButtonProps & { active?: boolean }) {
  const selected = props['aria-selected'] ?? props['aria-pressed'];
  return useMobileLayout()
    ? <SegmentedButton {...props} active={active ?? selected === true} className="agy-settings-segment" />
    : <button className={className} {...props} />;
}
