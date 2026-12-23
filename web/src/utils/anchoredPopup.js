// The anchor, scroll boundary and visual viewport use client coordinates.
export function popupRect(anchor, size, bounds, align = "start", belowFirst = false) {
  const { left, right, top, bottom } = bounds;
  const w = Math.min(size.width, Math.max(1, right - left));
  const h = Math.min(size.height, Math.max(1, bottom - top));
  const idealX =
    align === "end"
      ? anchor.right - w
      : align === "center"
        ? (anchor.left + anchor.right - w) / 2
        : anchor.left;
  // Sidebar menus stay attached to the pressed row rather than clamping a
  // full-height menu over it. Even input keyboard and pinch viewport changes
  // use the same rule; no device-specific coordinates.
  if (belowFirst) {
    const total = Math.max(1, bottom - top);
    const belowTop = Math.max(top, Math.min(bottom, anchor.bottom + 7));
    const aboveBottom = Math.max(top, Math.min(bottom, anchor.top - 7));
    const roomBelow = bottom - belowTop, roomAbove = aboveBottom - top;
    const flip = roomBelow < size.height && roomAbove > roomBelow;
    const room = flip ? roomAbove : roomBelow;
    // If neither side can expose even one target, the row may be covered.
    // Keep the menu reachable in the visible area instead of a sliver.
    const cover = room < Math.min(44, size.height, total);
    const maxHeight = Math.max(1, Math.floor(cover ? total : room));
    const height = Math.min(maxHeight, size.height);
    return {
      left: Math.max(left, Math.min(idealX, right - w)),
      top: cover ? Math.max(top,Math.min(belowTop,bottom-height)) :
        flip ? aboveBottom-height : belowTop,
      flip, maxHeight,
    };
  }
  const below = bottom - anchor.bottom - 7,
    above = anchor.top - top - 7;
  const flip = below < h && above > below;
  const idealY = flip ? anchor.top - h - 7 : anchor.bottom + 7;
  return {
    left: Math.max(left, Math.min(idealX, right - w)),
    top: Math.max(top, Math.min(idealY, bottom - h)),
    flip,
  };
}

export function bindPopup(node, anchor, { align = "start", boundary, belowFirst = false } = {}) {
  if (!node || !anchor) return () => {};
  const vv = window.visualViewport;
  const dialog = node.closest("dialog");
  const original = node.getAttribute("style");
  let frame,
    shown = false;
  Object.assign(node.style, {
    position: "fixed",
    inset: "auto",
    margin: "0",
    boxSizing: "border-box",
    overflowY: "auto",
    overscrollBehavior: "contain",
    visibility: "hidden",
    transform: "none",
    overflowWrap: "anywhere",
  });
  const safe = document.createElement("div");
  safe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.append(safe);
  function alignNow() {
    if (
      !node.isConnected ||
      !anchor.isConnected ||
      node.hidden ||
      (dialog && !dialog.open)
    )
      return;
    const css = getComputedStyle(safe);
    const x = vv?.offsetLeft || 0,
      y = vv?.offsetTop || 0;
    const edges = boundary?.getBoundingClientRect();
    const bounds = {
      left:
        Math.max(x, edges?.left ?? x) +
        Math.max(12, parseFloat(css.paddingLeft) || 0),
      top:
        Math.max(y + (parseFloat(css.paddingTop) || 0), edges?.top ?? y) + 10,
      right:
        Math.min(x + (vv?.width || innerWidth), edges?.right ?? Infinity) -
        Math.max(12, parseFloat(css.paddingRight) || 0),
      bottom:
        Math.min(
          y +
            (vv?.height || innerHeight) -
            (parseFloat(css.paddingBottom) || 0),
          edges?.bottom ?? Infinity,
        ) - 10,
    };
    node.style.maxWidth = Math.max(1, bounds.right - bounds.left) + "px";
    // Releasing a scrolled menu's height even temporarily clamps scrollTop to
    // zero. scrollHeight already includes its off-screen content at this width.
    if (!belowFirst) node.style.maxHeight = Math.max(1, bounds.bottom - bounds.top) + "px";
    const width = node.offsetWidth, height = belowFirst
      ? Math.max(node.offsetHeight, node.scrollHeight + (node.offsetHeight - node.clientHeight))
      : node.offsetHeight;
    if (!width || !height) return;
    const r = popupRect(
      anchor.getBoundingClientRect(),
      { width, height },
      bounds,
      align, belowFirst,
    );
    if (belowFirst) node.style.maxHeight = r.maxHeight + "px";
    node.style.left = r.left + "px";
    node.style.top = r.top + "px";
    node.style.transformOrigin =
      (align === "end" ? "right" : align === "center" ? "center" : "left") +
      (r.flip ? " bottom" : " top");
    node.style.visibility = "visible";
    if (
      !shown &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      node.animate?.(
        [
          { opacity: 0, transform: "scale(.975)" },
          { opacity: 1, transform: "scale(1)" },
        ],
        { duration: 145, easing: "cubic-bezier(.2,.7,.2,1)" },
      );
    }
    shown = true;
  }
  function schedule() {
    if (!frame)
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        alignNow();
      });
  }
  function onScroll(event) {
    // Scrolling the menu changes neither the anchor nor the viewport.
    if (belowFirst && node.contains(event.target)) return;
    schedule();
  }
  const resize = new ResizeObserver(schedule);
  for (const el of [node, anchor, boundary]) if (el) resize.observe(el);
  const opened = new MutationObserver(alignNow);
  if (dialog)
    opened.observe(dialog, { attributes: true, attributeFilter: ["open"] });
  window.addEventListener("resize", schedule);
  document.addEventListener("scroll", onScroll, true);
  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  alignNow();
  schedule();
  return () => {
    resize.disconnect();
    opened.disconnect();
    safe.remove();
    window.cancelAnimationFrame(frame);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("scroll", onScroll, true);
    vv?.removeEventListener("resize", schedule);
    vv?.removeEventListener("scroll", schedule);
    if (original === null) node.removeAttribute("style");
    else node.setAttribute("style", original);
  };
}
