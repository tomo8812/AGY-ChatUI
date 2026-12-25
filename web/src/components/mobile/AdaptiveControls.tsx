import React from 'react';
import { Action, Tabs } from '../../v87/chat.jsx';
import './account-workspace.css';

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement>;

export function AdaptiveAction({
  intent = 'secondary',
  className,
  ...props
}: ButtonProps & {
  intent?: 'primary' | 'secondary' | 'plain' | 'destructive';
}) {
  return <Action intent={intent} className={className} outline={intent === 'destructive' && /\bbtn-danger-outline\b/.test(className ?? '')} {...props} />;
}

export function AdaptiveSegments({ children, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { block?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <Tabs className={className} {...props}>
      {children}
    </Tabs>
  );
}

export function AdaptiveSegment({
  active,
  className,
  ...props
}: ButtonProps & { active?: boolean }) {
  const selected = props['aria-selected'] ?? props['aria-pressed'];
  return (
    <Action
      className={className}
      active={active ?? selected === true}
      {...props}
    />
  );
}
