import React, { useId } from 'react';
import { Toggle } from '../v87/chat.jsx';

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
      <Toggle
        id={switchId}
        checked={checked}
        disabled={disabled}
        label={ariaLabel || label}
        onChange={onChange}
      />
    </div>
  );
};
