import React, { useEffect, useRef, useState } from "react";
import { wordPages } from "../../../viewer/pages.js";
import { UnifiedViewerZoomShell } from "../../UnifiedViewerZoomShell";

export function WordPages({
  url,
  onRead,
}: {
  url: string;
  onRead: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState("loading");
  useEffect(() => {
    const parent = ref.current!;
    const controller = new AbortController();
    const host = document.createElement("div");
    host.style.cssText = "width:max-content;transform-origin:top left";
    parent.replaceChildren(host);
    let observer: ResizeObserver | undefined;
    setState("loading");
    void (async () => {
      const response = await fetch(url, {
        credentials: "include",
        signal: controller.signal,
      });
      if (!response.ok) throw Error();
      const pages = await wordPages(await response.arrayBuffer(), host);
      if (controller.signal.aborted) return;
      const viewport = parent.closest(
        ".viewer-zoom-scroll",
      ) as HTMLElement | null;
      const size = () => {
        const width = host.offsetWidth;
        if (!width) return;
        const factor = Math.min(
          parent.clientWidth / width,
          (viewport?.clientHeight || Infinity) / pages[0].offsetHeight,
        );
        host.style.transform =
          "translateX(" +
          Math.max(0, (parent.clientWidth - factor * width) / 2) +
          "px) scale(" +
          factor +
          ")";
        parent.style.height = Math.ceil(host.offsetHeight * factor) + "px";
      };
      observer = new ResizeObserver(size);
      observer.observe(viewport ?? parent);
      size();
      setState("ready");
    })().catch(() => {
      if (!controller.signal.aborted) setState("error");
    });
    return () => {
      controller.abort();
      observer?.disconnect();
      host.remove();
    };
  }, [url]);
  return (
    <UnifiedViewerZoomShell resetKey={url}>
      {state === "loading" && <div role="status">ページを読み込み中…</div>}
      {state === "error" && (
        <button onClick={onRead}>ページを表示できません。本文を開く</button>
      )}
      <div
        ref={ref}
        style={{
          overflow: "hidden",
          width: "100%",
          visibility: state === "ready" ? "visible" : "hidden",
        }}
      />
    </UnifiedViewerZoomShell>
  );
}
