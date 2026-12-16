import React, { useEffect, useRef, useState } from 'react';
import { copyPrivateChatLink } from '../utils/privateChatLink';
import { CheckIcon, PrivateLinkIcon } from './Icons';

/** A local permalink; this never creates a public copy or changes permissions. */
export function DesktopChatLink({ chatId }: { chatId: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const receiptTimer = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(receiptTimer.current);
    };
  }, []);

  const copy = async () => {
    const copied = await copyPrivateChatLink(chatId, () => mounted.current);
    if (!mounted.current) return;
    window.clearTimeout(receiptTimer.current);
    setResult(copied ? 'copied' : 'failed');
    receiptTimer.current = window.setTimeout(() => setResult(null), 2100);
  };

  return (
    <div className="web-thread-link">
      <button type="button" className="pill-btn web-thread-link-button" onClick={() => void copy()}
        aria-label="チャットへのリンクをコピー" title="自分のチャットを開くリンクをコピー">
        {result === 'copied' ? <CheckIcon size={16} /> :
          <PrivateLinkIcon />}
        <span>リンクをコピー</span>
      </button>
      <span className="web-thread-link-receipt" role="status" aria-live="polite" data-result={result ?? undefined}>
        {result === 'copied' ? 'リンクをコピーしました' : result === 'failed' ? 'リンクをコピーできませんでした' : ''}
      </span>
    </div>
  );
}
