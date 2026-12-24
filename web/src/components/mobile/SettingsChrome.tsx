import { cloneElement, useId, type ReactElement, type PropsWithChildren, type ReactNode } from 'react';
import { FieldRow, Row, Toggle } from '../../v87/chat.jsx';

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
  return (
    <div className="catalog-item agy-settings-catalog-row">
      <Row
        component="div"
        link
        linkComponent="button"
        chevron={!trailing}
        title={<span className="truncate">{title}</span>}
        after={trailing}
        contentClassName="agy-settings-list-button"
        linkProps={{ type: 'button', disabled: busy, 'aria-label': labelled ? title : undefined, onClick: onOpen }}
      />
      {control}
    </div>
  );
}

export function SettingsSearchFrame({ children }: PropsWithChildren) {
  return <label className="catalog-search">{children}</label>;
}

export function SettingsMobileSwitch({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Toggle
      id={id}
      label={label}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

export function SettingsField({
  heading,
  children,
  explicit = false,
  desktopClassName,
}: {
  heading: ReactElement;
  children: ReactElement<{ id?: string }>;
  explicit?: boolean;
  desktopClassName?: string;
}) {
  const id = useId();
  const inputId = children.props.id ?? id;
  return (
    <FieldRow
      className={desktopClassName ?? 'agy-settings-field'}
      label={explicit ? heading : <label htmlFor={inputId}>{heading}</label>}
      input={cloneElement(children, { id: inputId })}
    />
  );
}
