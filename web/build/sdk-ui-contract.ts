// The v87 styles name the SDK's CSS Module exports, not an independent
// styling surface. Give each referenced SDK slot one canonical CSS identity.
// All other class names retain Vite's postcss-modules default.
const v87SdkSlots: Readonly<Record<string, readonly string[]>> = {
  Button: ['Button', 'ButtonInner'],
  Checkbox: ['Checkbox', 'Container', 'Label'],
  RadioGroup: ['RadioLabel'],
  SegmentedControl: ['SegmentedControlOption'],
  Select: ['MenuList'],
  SelectControl: ['DropdownIcon', 'IndicatorWrapper', 'SelectControl', 'TriggerText'],
  Slider: ['MarksContainer', 'Range', 'Slider', 'SliderContainer', 'SliderLabel', 'SliderWrap', 'Thumb', 'Track', 'ValueInput'],
};

function sdkComponent(file: string): string | undefined {
  const normalized = file.split('?')[0].replace(/\\/g, '/');
  return /\/web\/vendor\/apps-sdk-ui\/src\/components\/([^/]+)\/\1\.module\.css$/.exec(normalized)?.[1];
}

function sdkSlots(file: string) {
  const component = sdkComponent(file);
  return component && Object.hasOwn(v87SdkSlots, component) ? { component, slots: v87SdkSlots[component] } : undefined;
}

// Vite's default, postcss-modules 9.0.1: string-hash (reverse djb2)
// over the module source and its first matching selector's line. Preserve it
// for every non-contract slot, including non-SDK CSS modules. No global
// aliases or synthetic CSS rules are injected into the dependency.
export function sdkScopedClassName(name: string, filename: string, css: string): string {
  const contract = sdkSlots(filename);
  if (contract?.slots.includes(name)) return `${contract.component}_${name}`;
  let hash = 5381;
  for (let i = css.length - 1; i >= 0; i--) hash = hash * 33 ^ css.charCodeAt(i);
  const line = css.substring(0, Math.max(0, css.indexOf('.' + name))).split(/[\r\n]/).length;
  return `_${name}_${(hash >>> 0).toString(36).slice(0, 5)}_${line}`;
}

// An SDK upgrade must not invent a missing slot (the old composes alias
// could export one that the component did not actually render).
export function verifySdkCssExports(filename: string, exports: Record<string, string>): void {
  const contract = sdkSlots(filename);
  if (!contract) return;
  for (const slot of contract.slots) {
    const canonical = `${contract.component}_${slot}`;
    if (exports[slot] !== canonical) {
      throw new Error(`SDK CSS slot contract changed: ${filename}:${slot} (expected ${canonical})`);
    }
  }
}
