import React, { useId } from 'react';
import { useMobileLayout } from './mobile/MobileKonsta';
import { SettingsMobileSwitch } from './mobile/SettingsChrome';

interface ToggleSwitchProps {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  label: string;
  ariaLabel?: string;
  description?: string;
  onChange: (nextChecked: boolean) => void;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  id,
  checked,
  disabled = false,
  label,
  ariaLabel,
  description,
  onChange,
}) => {
  const autoId = useId();
  const mobile = useMobileLayout();
  const switchId = id ?? `toggle-${autoId}`;
  const hasVisibleText = Boolean(label || description);

  return (
    <div className={`toggle-setting-row ${disabled ? 'is-disabled' : ''}`}>
      {hasVisibleText && (
        <label htmlFor={switchId} className="toggle-setting-text">
          <span className="toggle-setting-title">{label}</span>
          {description && <span className="muted-xs toggle-setting-desc">{description}</span>}
        </label>
      )}
      {mobile ? (
        <SettingsMobileSwitch id={switchId} checked={checked} disabled={disabled}
          label={ariaLabel || label} onChange={onChange} />
      ) : <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel || label}
        disabled={disabled}
        className={`toggle-switch ${checked ? 'is-on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="toggle-switch-thumb" aria-hidden="true" />
      </button>}
    </div>
  );
};
