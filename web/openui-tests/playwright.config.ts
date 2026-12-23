// Separate from the production preview: this proof has no AGY server or credentials.
import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir:'.',testMatch:'surface.spec.ts',workers:1,retries:0,
  use:{baseURL:'http://127.0.0.1:5176',serviceWorkers:'block'},
  projects:[{name:'desktop',use:{...devices['Desktop Chrome'],...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{launchOptions:{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}}:{})}},
    {name:'mobile',use:{...devices['iPhone 13']}}],
  webServer:{command:'npm run dev -- --host 127.0.0.1 --port 5176 --strictPort',cwd:new URL('..',import.meta.url).pathname,url:'http://127.0.0.1:5176/openui-proof.html',reuseExistingServer:false},
});
