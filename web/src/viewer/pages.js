import { renderAsync } from "./word-engine.js";
// Lay out at print size. Only the outer sheet is scaled, so resizing cannot reflow text.
export async function wordPages(bytes, host) {
  const shadow = host.attachShadow({ mode: "open" });
  const body = document.createElement("div");
  shadow.append(body);
  await renderAsync(bytes, body, body, {
    useBase64URL: true,
    renderAltChunks: false,
    ignoreLastRenderedPageBreak: false,
  });
  body.querySelectorAll("a").forEach((a) => a.removeAttribute("href"));
  const style = document.createElement("style");
  style.textContent =
    ".docx-wrapper{background:transparent;padding:0;display:block}.docx-wrapper>section.docx{margin:0 auto 12px;box-shadow:none;flex-shrink:0}article img{max-width:100%;object-fit:contain}";
  shadow.append(style);
  const pages = [...body.querySelectorAll(".docx-wrapper>section")];
  if (!pages.length) throw Error("ページがありません");
  await Promise.all(
    [...body.querySelectorAll("img")].map((i) => i.decode?.().catch(() => {})),
  );
  await document.fonts?.ready;
  for (const page of pages) {
    const article = page.querySelector(":scope>article");
    if (!article || page.querySelectorAll(":scope>article").length !== 1)
      continue;
    const css = getComputedStyle(page);
    const limit =
      parseFloat(css.minHeight) -
      parseFloat(css.paddingTop) -
      parseFloat(css.paddingBottom);
    if (!(limit > 0)) continue;
    let sheet = page,
      part = article;
    for (const el of [...article.children]) {
      if (part !== article) part.append(el);
      if (
        el === part.firstElementChild ||
        el.offsetTop + el.offsetHeight - part.offsetTop <= limit + 1
      )
        continue;
      const next = page.cloneNode(false);
      part = article.cloneNode(false);
      for (const child of page.children)
        next.append(child === article ? part : child.cloneNode(true));
      sheet.after(next);
      sheet = next;
      part.append(el);
    }
  }
  return [...body.querySelectorAll(".docx-wrapper>section")];
}
export function pinch(start, ratio, min = 1, max = 5) {
  return {
    scale: Math.max(min, Math.min(max, start * ratio)),
    dismiss: start <= min + 0.001 && ratio <= 0.73,
  };
}
