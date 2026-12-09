import React, { useLayoutEffect, useRef, useState } from 'react';
import type { RichStateStore } from '../RichStateStore';
import { text } from '../runtime';

type Field = HTMLInputElement | HTMLTextAreaElement;
type Composition = { field: Field; ended: boolean; discarded: boolean; frame?: number };
const pendingFields = new WeakSet<EventTarget>();
export const isRichTextImePending = (field: EventTarget | null): boolean => field !== null && pendingFields.has(field);

interface Props {
  store: RichStateStore;
  bind: string;
  value: string;
  label: string;
  multiline: boolean;
  placeholder?: string;
  maxLength: number;
  onCommit: (value: string) => void;
}

export function RichTextInput({ store, bind, value, label, multiline, maxLength, placeholder, onCommit }: Props) {
  const composition = useRef<Composition | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const currentCommit = useRef(onCommit);
  useLayoutEffect(() => { currentCommit.current = onCommit; }, [onCommit]);

  const currentValue = () => text(store.getStateValue(bind));
  const release = (active: Composition) => {
    if (active.frame !== undefined) cancelAnimationFrame(active.frame);
    pendingFields.delete(active.field);
    composition.current = null;
  };

  useLayoutEffect(() => {
    const unsubscribe = store.subscribeKeyWrite(bind, () => {
      const active = composition.current;
      if (!active) return;
      active.discarded = true;
      setMarked(null);
    });
    return () => {
      unsubscribe();
      if (composition.current) release(composition.current);
      setMarked(null);
    };
  }, [store, bind]);

  const start = (field: Field) => {
    if (composition.current) release(composition.current);
    const active: Composition = { field, ended: false, discarded: false };
    composition.current = active;
    pendingFields.add(field);
    return active;
  };
  const finish = (active: Composition) => {
    if (composition.current !== active) return;
    const value = active.field.value;
    release(active);
    setMarked(null);
    if (!active.field.isConnected) return;
    if (active.discarded) {
      active.field.value = currentValue();
      return;
    }
    if (value !== currentValue()) currentCommit.current(value);
  };

  const common = {
    value: marked ?? value, placeholder, maxLength,
    onCompositionStart: (event: React.CompositionEvent<Field>) => {
      const previous = composition.current;
      if (previous?.ended) finish(previous);
      start(event.currentTarget);
    },
    onCompositionEnd: (event: React.CompositionEvent<Field>) => {
      const active = composition.current;
      if (!active || active.field !== event.currentTarget || active.ended) return;
      active.ended = true;
      if (!active.discarded) setMarked(active.field.value);
      // Chromium delivers final DOM before compositionend; some sequences
      // deliver another input afterward. One paint boundary handles both.
      active.frame = requestAnimationFrame(() => finish(active));
    },
    onInput: (event: React.FormEvent<Field>) => {
      const native = event.nativeEvent as InputEvent;
      const field = event.currentTarget;
      const active = composition.current ?? (native.isComposing ? start(field) : null);
      if (!active) return;
      if (active.discarded) {
        field.value = currentValue();
      } else {
        setMarked(field.value);
      }
    },
    onChange: (event: React.ChangeEvent<Field>) => {
      if (composition.current || (event.nativeEvent as InputEvent).isComposing) return;
      if (event.currentTarget.value !== currentValue()) onCommit(event.currentTarget.value);
    },
  };
  return <label className="field">{label}{multiline ? <textarea rows={4} {...common}/> : <input type="text" {...common}/>}</label>;
}
