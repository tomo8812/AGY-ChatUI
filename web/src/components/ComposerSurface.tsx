import React, {forwardRef, useImperativeHandle, useLayoutEffect, useRef} from 'react';
import { Writing } from '../v87/chat.jsx';
import { bindComposerSizing } from '../utils/composerSizing';
import { ShellButton } from './mobile/MobileShell';
import { SendIcon } from './Icons';
import './composer.css';

// Both chat and artifact request composers use these exact presentation and
// sizing primitives. Their distinct draft stores and submit actions stay owned
// by their host, so opening a file cannot consume an unrelated chat draft.
export function ComposerSurface({className='', ...props}: React.ComponentProps<'form'>) {
  return <form className={['composer-box',className].filter(Boolean).join(' ')} {...props}/>;
}

export const ComposerTextArea = forwardRef<HTMLTextAreaElement, React.ComponentPropsWithoutRef<'textarea'>>(
  function ComposerTextArea({value, ...props}, forwarded) {
    const ref=useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(forwarded,()=>ref.current!,[]);
    useLayoutEffect(()=>ref.current ? bindComposerSizing(ref.current) : undefined,[value]);
    return <Writing {...props} composer ref={ref} value={value} data-model-composer-input=""/>;
  }
);

type SendButtonProps = React.ComponentProps<typeof ShellButton>;
export function ComposerSendButton({className='',children,...props}: SendButtonProps) {
  return <ShellButton type="submit" className={['send-btn',className].filter(Boolean).join(' ')} {...props}>
    {children===undefined?<SendIcon size={24}/>:children}
  </ShellButton>;
}
