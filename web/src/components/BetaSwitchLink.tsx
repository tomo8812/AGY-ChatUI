import React, { useState } from 'react';

const policyMessage = 'AGY_BETA_NETWORK_ONLY';

function controllerBypassesBeta(worker: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (ok: boolean) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(ok);
    };
    const timeout = setTimeout(() => finish(false), 350);
    channel.port1.onmessage = ({ data }) => finish(data?.type === policyMessage && data.ok === true);
    try {
      worker.postMessage({ type: policyMessage }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

export function BetaSwitchLink({ className, children, chatId }: { className?: string; children?: React.ReactNode; chatId?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const href = chatId ? `/beta/?chatId=${encodeURIComponent(chatId)}` : '/beta/';
  return <>
    <a className={className} href={href} aria-busy={busy || undefined} onClick={async (event) => {
      const sw = navigator.serviceWorker;
      if (!sw?.controller) return;
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setNeedsReload(false);
      try {
        if (!(await controllerBypassesBeta(sw.controller))) {
          // Older shells cached every navigation under '/'. Don't send this navigation
          // through that controller; request the new worker and let the user retry.
          void sw.getRegistration().then((registration) => registration?.update()).catch(() => {});
          setNeedsReload(true);
          return;
        }
        window.location.assign(href);
      } finally {
        setBusy(false);
      }
    }}>
      {children ?? 'ベータ版を試す'}
    </a>
    {needsReload && <span className="muted-xs" role="status">画面を更新してから、もう一度お試しください。</span>}
  </>;
}
