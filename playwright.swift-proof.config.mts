import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
 testDir:'./e2e',
 testMatch:['openui-swift-upstream-fixtures.spec.ts','openui-native-stream.spec.ts','openui-pwa-entry-proof.spec.ts','openui-paired-renderers.spec.ts'],
 outputDir:process.env.AGY_SWIFT_PROOF_OUT,workers:1,retries:0,timeout:90000,
 use:{serviceWorkers:'block',actionTimeout:7000},
 projects:[
  {name:'pc-chromium',use:{...devices['Desktop Chrome'],browserName:'chromium',viewport:{width:1280,height:720},...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{launchOptions:{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}}:{})}},
  {name:'iphone-webkit',use:{...devices['iPhone 13'],browserName:'webkit',hasTouch:true,isMobile:true,viewport:{width:390,height:844}}},
 ],
});
