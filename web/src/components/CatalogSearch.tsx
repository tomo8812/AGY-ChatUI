import { useCallback, useLayoutEffect, useRef } from 'react';
import { CloseIcon, SearchIcon } from './Icons';

/** UI-only matching over records the current account has already loaded. */
export function catalogMatch(query: string, ...fields: (string | undefined)[]): boolean {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
  const haystack = normalize(fields.join(' '));
  return normalize(query).trim().split(/\s+/).every(part => haystack.includes(part));
}

export function CatalogSearch({ value, label, onChange }: {
  value: string; label: string; onChange: (next: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="catalog-search" role="search" aria-label={label}>
    <SearchIcon size={19} aria-hidden="true" />
    <input ref={input} type="search" placeholder={label} aria-label={label} value={value}
      autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape' && value) {
          event.preventDefault();
          event.stopPropagation();
          onChange('');
        }
      }}
      onChange={event => onChange(event.currentTarget.value)} />
    {value && <button type="button" aria-label="検索をクリア" onClick={() => {
      onChange('');
      input.current?.focus({preventScroll:true});
    }}><CloseIcon size={15}/></button>}
  </div>;
}

// Ignore results from an older reload (including a late callback from a
// project we have left). Never change the server session or cancel a save.
export function useCatalogRequest(scopeKey: string) {
  const current = useRef({ scopeKey, version: 0 });
  useLayoutEffect(() => {
    const scope = { scopeKey, version: 0 };
    current.current = scope;
    return () => { scope.version++; };
  }, [scopeKey]);
  return useCallback(() => {
    const scope = current.current;
    if (scope.scopeKey !== scopeKey) return null;
    const version = ++scope.version;
    return () => current.current === scope && version === scope.version;
  }, [scopeKey]);
}
