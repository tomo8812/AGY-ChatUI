export { bindComposerSizing } from "../utils/composerSizing";
import React, {
  Children,
  useSyncExternalStore,
  useState,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
} from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { AppsSDKUIProvider } from "@openai/apps-sdk-ui/components/AppsSDKUIProvider";
import { LoadingIndicator } from "@openai/apps-sdk-ui/components/Indicator";
import { TextLink } from "@openai/apps-sdk-ui/components/TextLink";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { Textarea } from "@openai/apps-sdk-ui/components/Textarea";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { Switch } from "@openai/apps-sdk-ui/components/Switch";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { PortalHost } from "./portal";
export { TextLink, LoadingIndicator };
export { Avatar } from "@openai/apps-sdk-ui/components/Avatar";
const subscriptions = new Set();
let observer;
function listen(fn) {
  subscriptions.add(fn);
  if (!observer) {
    observer = new MutationObserver(() => subscriptions.forEach((f) => f()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-layout-mode", "data-theme"],
    });
  }
  return () => {
    subscriptions.delete(fn);
    if (!subscriptions.size) {
      observer.disconnect();
      observer = null;
    }
  };
}
const mode = () => document.documentElement.dataset.layoutMode === "mobile";
export const useMobile = () => useSyncExternalStore(listen, mode);
const theme = () => document.documentElement.dataset.theme || "light";
export function Root({ children }) {
  const current = useSyncExternalStore(listen, theme);
  useLayoutEffect(() => {
    document.body.dataset.theme = current;
  }, [current]);
  return <AppsSDKUIProvider linkComponent="a">{children}</AppsSDKUIProvider>;
}
export function Action({
  mobileVariant,
  mobileClassName,
  mobileSize,
  inline,
  rounded,
  clear,
  outline,
  small,
  large,
  component,
  colors,
  intent,
  className = "",
  children,
  ...props
}) {
  const mobile = useMobile();
  const cls = [className, mobile && mobileClassName].filter(Boolean).join(" ");
  const tone = intent || mobileVariant || props["data-intent"];
  const danger =
    tone === "destructive" || /btn-danger|mobile-row-delete/.test(cls);
  const solid =
    tone === "primary" ||
    /btn-primary|sidebar-new-chat-pill|send-btn|stop-btn/.test(cls);
  const variant = solid
    ? "solid"
    : outline || tone === "secondary" || /btn-secondary|btn-danger-outline/.test(cls)
      ? "outline"
      : "ghost";
  const size =
    large || mobileSize === "large"
      ? "lg"
      : small || mobileSize === "small" || /btn-(xs|sm)/.test(cls)
        ? "sm"
        : "md";
  const icon =
    /^(circle-icon-btn|icon-btn|project-round-control|sidebar-avatar-btn|send-btn|stop-btn|composer-icon-btn)/.test(
      cls,
    ) ||
    (!cls && !!props["aria-label"]);
  if (props.role === "switch" && /toggle-switch/.test(cls))
    return (
      <Toggle
        id={props.id}
        label={props["aria-label"]}
        disabled={props.disabled}
        checked={props["aria-checked"]}
        onChange={props.onClick ? () => props.onClick() : undefined}
      />
    );
  return (
    <Button
      {...props}
      variant={variant}
      color={danger ? "danger" : "primary"}
      size={size}
      uniform={icon}
      className={"chat-action " + cls}
      data-mobile-variant={mobileVariant}
      data-chat-action=""
    >
      {children}
    </Button>
  );
}
export function Toggle({ id, label, disabled, checked, onChange }) {
  return (
    <Switch
      id={id}
      className="chat-switch"
      aria-label={label}
      disabled={disabled}
      checked={!!checked}
      onCheckedChange={onChange}
    />
  );
}
export function Field({ type, className = "", ...props }) {
  if (
    type &&
    !["text", "search", "email", "url", "password", "number", "tel"].includes(
      type,
    )
  )
    return <input type={type} className={className} {...props} />;
  return (
    <Input
      {...props}
      className={"chat-input " + className}
      type={type}
      size="lg"
    />
  );
}
export function Writing({ className = "", composer = false, ...props }) {
  return (
    <Textarea
      {...props}
      variant={composer ? "ghost" : "outline"}
      className={composer ? "chat-writing" : "chat-notes " + className}
    />
  );
}
export function Choice({
  children,
  value,
  onChange,
  id,
  disabled,
  className,
  ...props
}) {
  const [host, setHost] = useState(null);
  const ref = useRef(null);
  useLayoutEffect(
    () => setHost(ref.current.closest("dialog") || document.body),
    [],
  );
  const options = Children.toArray(children)
    .filter(React.isValidElement)
    .map(({ props: p }) => ({
      value: String(p.value ?? p.children),
      label: Children.toArray(p.children).join(""),
      disabled: p.disabled,
    }));
  return (
    <div className="chat-choice" ref={ref}>
      <PortalHost.Provider value={host}>
        <Select
          id={id}
          value={String(value ?? "")}
          options={options}
          disabled={disabled}
          aria-label={props["aria-label"]}
          block
          onChange={(o) => {
            const target = { id, value: o.value };
            onChange?.({ target, currentTarget: target });
          }}
        />
      </PortalHost.Provider>
    </div>
  );
}
export function Tabs({ children, className, rounded, strong, ...props }) {
  const items = Children.toArray(children).filter(React.isValidElement);
  const index = items.findIndex(
    ({ props: p }) => p.active || p["aria-selected"] || p["aria-pressed"],
  );
  return (
    <SegmentedControl
      {...props}
      size="lg"
      className={
        "chat-segments " +
        (className === "project-hub-tabs" ? "chat-project-tabs" : "")
      }
      value={String(index)}
      onChange={(i) => items[+i]?.props.onClick?.()}
    >
      {items.map(({ props: p }, i) => (
        <SegmentedControl.Option
          value={String(i)}
          key={i}
          id={p.id}
          disabled={p.disabled}
          {...(p.role === "tab"
            ? {
                role: "tab",
                "aria-selected": i === index,
                "aria-checked": undefined,
              }
            : {})}
          aria-label={p["aria-label"]}
        >
          {p.children}
        </SegmentedControl.Option>
      ))}
    </SegmentedControl>
  );
}
export function Row({
  component: Tag = "div",
  className = "",
  contentClassName = "",
  linkProps,
  media,
  title,
  subtitle,
  text,
  after,
  chevron,
  menuListItemActive,
  children,
}) {
  return (
    <Tag className={"chat-row " + className}>
      <Action
        {...linkProps}
        className={"chat-row-action " + contentClassName}
        data-selected={menuListItemActive ? "" : undefined}
      >
        {media}
        <span className="chat-row-text">
          {title}
          {text}
          {subtitle && <small>{subtitle}</small>}
        </span>
        {after}
        {(chevron ?? !!linkProps?.["data-category"]) && (
          <span aria-hidden="true">›</span>
        )}
      </Action>
      {children}
    </Tag>
  );
}
// The sidebar owns its long-press menu; the project's row owns its navigation.
// Both use exactly the same title, row, truncation and touch styling.
export function HistoryRow({className = "", title, ...props}) {
  return <Row {...props} className={className + " mobile-sidebar-row"}
    title={<span className="mobile-row-title" title={typeof title === "string" ? title : undefined}>{title}</span>} />;
}
// Read the scoped list once per revision, not each conversation's full detail.
// Keep the normal titles/row interaction usable while a summary is loading.
export function useProjectPromptPreviews(project, chats, listChats) {
  const id = project?.id, owner = project?.userId;
  const revision = useMemo(() => id && JSON.stringify(chats.filter((c) => c.projectId === id && c.userId === owner)
    .map((c) => [c.id, c.lastMessageAt, c.promptRecoverySeq])), [id, owner, chats]);
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!id || revision === "[]") return;
    const request = new AbortController();
    listChats({projectId: id}, request.signal).then(({chats: rows}) => {
      if (request.signal.aborted) return;
      const byChat = new Map(rows.filter((row) => row.projectId === id && row.userId === owner)
        .map((row) => [row.id, row]));
      setSnapshot({id, owner, revision, byChat});
    }).catch(() => {
      if (!request.signal.aborted) setSnapshot(null);
    });
    return () => request.abort();
  }, [id, owner, revision, listChats]);
  return (chat) => {
    if (!id || snapshot?.id !== id || snapshot.owner !== owner || snapshot.revision !== revision) return undefined;
    const row = snapshot.byChat.get(chat.id);
    return row && chat.lastMessageAt === row.lastMessageAt && row.latestUserPrompt?.trim()
      ? row.latestUserPrompt : undefined;
  };
}
export function Group({ className = "", children }) {
  return <div className={"chat-group-list " + className}>{children}</div>;
}
export function Header({ className, left, title, right }) {
  return (
    <header className={"chat-navbar " + className}>
      {left || <span />}
      {title}
      {right || <span />}
    </header>
  );
}
export function FieldRow({ label, input, className }) {
  return (
    <div className={"chat-field " + className}>
      {label}
      {input}
    </div>
  );
}
export function Plain({
  component: Tag = "div",
  children,
  className,
  highlight,
  top,
  innerClassName,
  contentWrap,
  ...props
}) {
  return (
    <Tag className={className} {...props}>
      {children}
    </Tag>
  );
}
export function Sheet({
  component: Tag,
  backdrop,
  opened,
  onBackdropClick,
  children,
  ...props
}) {
  if (Tag) return <Tag {...props}>{children}</Tag>;
  return (
    <div
      className="chat-screen"
      onClick={(e) => {
        if (e.target === e.currentTarget) onBackdropClick?.();
      }}
    >
      <div {...props}>{children}</div>
    </div>
  );
}
import { bindPopup } from "../utils/anchoredPopup.js";
import {usePopupPresence} from "../hooks/usePopupPresence";
export { bindPopup };
export function Context({ target, className, children, ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => bindPopup(ref.current,target?.current??target,{
    align:/project-actions-popover|workspace-ios-menu/.test(className)?"end":"start",
    belowFirst:className==="mobile-row-menu"
  }), [target,className]);
  return <div ref={ref} className={"chat-context " + className} {...props}>{children}</div>;
}
export const HeaderPopup = React.forwardRef(function HeaderPopup({open=true,...props},forwarded){
  const ref = useRef(null);
  const shown=usePopupPresence(ref,open);
  React.useImperativeHandle(forwarded,()=>ref.current,[shown]);
  useLayoutEffect(()=>{
    const node=ref.current;
    if(!node)return;
    const anchor=node.parentElement.querySelector("button[aria-controls]");
    return bindPopup(node,anchor,{align:(props.className ?? "").includes("quota")?"center":"end"});
  },[props.className,shown]);
  return shown?<div {...props} ref={ref} aria-hidden={!open||undefined}/>:null;
});
export function Progress({ progress, className }) {
  return <progress className={className} value={progress} max={1} />;
}
import { Menu } from "@openai/apps-sdk-ui/components/Menu";
export { EffortPicker } from "./reasoning.jsx";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";

export function Status({ className = "", ...props }) {
  const color = /warn/.test(className)
    ? "warning"
    : /danger|error/.test(className)
      ? "danger"
      : /ok|success/.test(className)
        ? "success"
        : "secondary";
  return <Badge {...props} color={color} pill className={className} />;
}
export function AddMenu({ trigger, items, opened, menuRef, open, close }) {
  const mobile = useMobile();
  return (
    <Menu forceOpen={opened} onOpen={open} onClose={close}>
      <Menu.Trigger>{trigger}</Menu.Trigger>
      <Menu.Content align="start" side="top" sideOffset={10} width={224}>
        <div
          ref={menuRef}
          id="composer-add-menu"
          aria-label="追加"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
          }}
        >
          {Children.toArray(items).map(({ props: p }, i) =>
            p.className === "composer-mobile-action" && !mobile ? null : (
              <Menu.Item
                key={i}
                className="chat-add-item"
                disabled={p.disabled}
                onSelect={(event) => {
                  event.preventDefault();
                  p.onClick(event);
                }}
              >
                {p.children}
              </Menu.Item>
            ),
          )}
        </div>
      </Menu.Content>
    </Menu>
  );
}
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
export function Notice({ children, role, className = "", ...props }) {
  return (
    <Alert
      {...props}
      role={role}
      color="danger"
      variant="soft"
      description={children}
      className={
        "chat-notice " +
        (typeof className === "string" && className.includes("composer-notice") ? "composer-notice" : "")
      }
    />
  );
}
export { EmptyMessage } from "@openai/apps-sdk-ui/components/EmptyMessage";
