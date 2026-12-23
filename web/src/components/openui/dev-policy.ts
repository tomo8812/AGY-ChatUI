// react-lang 1.1.1's development bootstrap imports a CDN inspector, even when
// publishObservability is false. Reserve its own auto-mount flag before the
// first renderer import. Production has no bootstrap and needs no flag.
if (import.meta.env.DEV) {
  Reflect.set(globalThis, Symbol.for('openui.devtools.autoMount'), true);
}
export {};
