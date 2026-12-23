import { createContext, useContext, type PropsWithChildren } from 'react';
import { KonstaProvider } from 'konsta/react';
import './konsta-ios.generated.css';
import './intelligent-ui-mobile.css';
import './mobileExtensions.css';

const MobileMode = createContext(false);

export function useIntelligentUiMobile() {
  return useContext(MobileMode);
}

/** The wrapper/provider tree is stable across resize. Only the mobile appearance changes. */
export function IntelligentUiMobile({
  children, dark, mobile,
}: PropsWithChildren<{ dark: boolean; mobile: boolean }>) {
  return (
    <MobileMode.Provider value={mobile}>
      <KonstaProvider theme="ios" dark={dark}>
        <div className={mobile ? `agy-openui-ios k-ios${dark ? ' dark' : ''}` : 'agy-openui-desktop-pass-through'}>
          {children}
        </div>
      </KonstaProvider>
    </MobileMode.Provider>
  );
}
