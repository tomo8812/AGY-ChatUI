import { Children, cloneElement, useId, type ReactElement, isValidElement, type ChangeEvent, type HTMLAttributes, type InputHTMLAttributes, type PropsWithChildren, type ReactNode } from 'react';
import { Glass, ListInput, ListItem, Toggle } from 'konsta/react';
import { useMobileLayout } from './MobileKonsta';

export { AdaptiveAction as SettingsAction, AdaptiveSegments as SettingsSegments, AdaptiveSegment as SettingsSegment } from './AdaptiveControls';

interface SettingsCatalogRowProps {
  title: string;
  trailing?: ReactNode;
  control?: ReactNode;
  labelled?: boolean;
  busy: boolean;
  onOpen: () => void;
}
export function SettingsCatalogRow({ title, trailing, control, labelled, busy, onOpen }: SettingsCatalogRowProps) {
  const mobile = useMobileLayout();
  if (!mobile) return (
    <div className="catalog-item">
      <button type="button" disabled={busy} aria-label={labelled ? title : undefined} onClick={onOpen}>
        <span className="truncate">{title}</span>
        {trailing}
      </button>
      {control}
    </div>
  );
  return (
    <div className="agy-settings-catalog-row">
      <ListItem component="div" link linkComponent="button" chevron={!trailing}
        title={<span className="truncate">{title}</span>} after={trailing}
        contentClassName="agy-settings-list-button" innerClassName="agy-settings-list-inner" titleWrapClassName="agy-settings-list-title"
        linkProps={{ type: 'button', disabled: busy, 'aria-label': labelled ? title : undefined, onClick: onOpen }} />
      {control}
    </div>
  );
}

export function SettingsSearchFrame({ children }: PropsWithChildren) {
  const mobile = useMobileLayout();
  if (!mobile) return <label className="catalog-search">{children}</label>;
  // Searchbar renders a type=text field. Use the same Glass component around our
  // existing, named type=search input so search semantics and focus are preserved.
  return <Glass component="label" highlight={false} className="catalog-search agy-settings-search">{children}</Glass>;
}

interface KonstaSwitchCarrierProps extends HTMLAttributes<HTMLLabelElement> {
  'data-switch-id': string;
  'data-switch-label': string;
  'data-switch-checked': boolean;
}

// Konsta 5.6 forwards component attributes to its wrapping label, not to its
// internal checkbox. Carry the established switch semantics to that one
// native input; keep the library's controlled input, handler and visual parts.
function KonstaSwitchCarrier({
  children, 'data-switch-id': id, 'data-switch-label': label, 'data-switch-checked': checked, ...props
}: KonstaSwitchCarrierProps) {
  return (
    <label {...props}>
      {Children.map(children, child =>
        isValidElement<InputHTMLAttributes<HTMLInputElement>>(child) && child.type === 'input'
          ? cloneElement(child, { id, role: 'switch', 'aria-label': label, 'aria-checked': checked })
          : child
      )}
    </label>
  );
}

export function SettingsMobileSwitch({ id, label, checked, disabled, onChange }: {
  id: string; label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void;
}) {
  return <Toggle component={KonstaSwitchCarrier} className="agy-settings-konsta-toggle"
    colors={{
      bgIos: 'agy-settings-toggle-track',
      checkedBgIos: 'agy-settings-toggle-track is-on',
      thumbBgIos: 'agy-settings-toggle-thumb',
    }}
    checked={checked} disabled={disabled} data-switch-id={id} data-switch-label={label} data-switch-checked={checked}
    onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.currentTarget.checked)} />;
}

/** Keep the original native field for password managers, input constraints, IME,
 * textarea rows and the iOS select picker. The label is always a real label. */
export function SettingsField({ heading, children, explicit = false, desktopClassName }: {
  heading: ReactElement; children: ReactElement<{ id?: string }>; explicit?: boolean; desktopClassName?: string;
}) {
  const id = useId();
  if (!useMobileLayout()) return explicit
    ? <div className={desktopClassName ?? "form-group"}>{heading}{children}</div>
    : <label className="field">{heading}{children}</label>;
  const inputId = children.props.id ?? id;
  return <ListInput component="div" className="agy-settings-field"
    label={explicit ? heading : <label htmlFor={inputId}>{heading}</label>}
    input={cloneElement(children, { id: inputId })} />;
}
