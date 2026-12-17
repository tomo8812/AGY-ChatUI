import path from 'node:path';
import { createRequire } from 'node:module';
const world = 'agy-cdp-probe-observer';
const binding = '__agyCdpProbeWire';
const expectedTop = 'https://artifact.invalid/.agy-verify-shell';
export function acceptBinding(event, state, room) {
  const { contexts, parents, urls, root, top } = state;
  if (event.name !== binding || top !== expectedTop || typeof event.payload !== 'string' || event.payload.length > 4096) return null;
  const c = contexts.get(event.executionContextId);
  if (!c || c.name !== world || c.isDefault || !c.frame || parents.get(c.frame) !== root || urls.get(c.frame) !== room) return null;
  let a;
  try { a = JSON.parse(event.payload); } catch { return null; }
  if (!Array.isArray(a) || a.length < 2 || a.length > 3 || typeof a[0] !== 'string' || !['ready', 'csp', 'error'].includes(a[1])) return null;
  if (a[1] === 'error' && (typeof a[2] !== 'string' || a[2].length > 200)) return null;
  if (a[1] === 'csp' && (!a[2] || typeof a[2].directive !== 'string' || typeof a[2].blocked !== 'string' || a[2].blocked.length > 150)) return null;
  return a;
}
export function createChromiumPoc(runtimeDir, fixtureEntry) {
  const require = createRequire(path.join(runtimeDir, 'poc-driver', 'package.json'));
  const { launch } = require('puppeteer-core');
  return { async launch(opts) {
    const executablePath = process.env.AGY_POC_CHROMIUM_BIN;
    if (!executablePath?.startsWith(runtimeDir + '/playwright/') || !executablePath.endsWith('/chrome-headless-shell')) {
      throw Error('Probe requires the same provisioned headless shell');
    }
    const browser = await launch({ executablePath, headless:'shell', pipe:true, acceptInsecureCerts:false, args:opts.args });
    const ctx = await browser.createBrowserContext({ downloadBehavior:{ policy:'deny' } });
    return { close: () => browser.close(), async newPage(o) {
      if (!o.javaScriptEnabled || o.acceptDownloads !== false || o.serviceWorkers !== 'block') throw Error('Only protected HTML verification is supported');
      const p = await ctx.newPage();
      await p.setViewport(o.viewport);
      await p.setBypassServiceWorker(true);
      await p.evaluateOnNewDocument(() => {
        if (self.ServiceWorkerContainer) ServiceWorkerContainer.prototype.register = async () => undefined;
      });
      const client = p.mainFrame().client;
      const state = { contexts:new Map(), parents:new Map(), urls:new Map(), root:'', top:'' };
      let observer, deliveryError = null, unknownTargetCount = 0;
      client.on('Runtime.executionContextCreated', ({context:c}) => state.contexts.set(c.id, {name:c.name, frame:c.auxData?.frameId, isDefault:c.auxData?.isDefault}));
      client.on('Runtime.executionContextDestroyed', ({executionContextId:id}) => state.contexts.delete(id));
      client.on('Runtime.executionContextsCleared', () => state.contexts.clear());
      client.on('Page.frameAttached', f => state.parents.set(f.frameId,f.parentFrameId));
      client.on('Page.frameDetached', f => { state.parents.delete(f.frameId); state.urls.delete(f.frameId); });
      client.on('Page.frameNavigated', ({frame:f}) => {
        state.urls.set(f.id,f.url);
        if (f.id === state.root) state.top = f.url;
        if (f.parentId) state.parents.set(f.id,f.parentId);
      });
      p.on('frameattached', f => { if (f.client !== client) unknownTargetCount++; });
      await client.send('Page.enable');
      const tree = await client.send('Page.getFrameTree');
      state.root = tree.frameTree.frame.id;
      state.top = tree.frameTree.frame.url;
      await client.send('Runtime.enable');
      const contextFacade = {
        async exposeBinding(name, call) {
          if (name !== '__agyReportVerification' || observer) throw Error('Unexpected binding');
          observer = call;
          client.on('Runtime.bindingCalled', e => {
            const a = acceptBinding(e,state,fixtureEntry);
            if (!a) return;
            const f = p.frames().find(f => f._id === state.contexts.get(e.executionContextId)?.frame);
            if (!f || f.parentFrame() !== p.mainFrame() || f.client !== client) return;
            call({frame:f}, ...a);
          });
          await client.send('Runtime.addBinding', {name:binding,executionContextName:world});
        },
        async addInitScript(fn, nonce) {
          if (!observer || typeof nonce !== 'string') throw Error('Unregistered synthetic observer');
          const source = 'Object.defineProperty(globalThis,"__agyReportVerification",{value:(...a)=>globalThis.' +
              binding + '(JSON.stringify(a))}); (' + fn.toString() + ')(' + JSON.stringify(nonce) + ');';
          await client.send('Page.addScriptToEvaluateOnNewDocument',{source,worldName:world});
        },
        async route(pattern, handle) {
          if (pattern !== '**/*') throw Error('All network requests must be intercepted');
          await p.setRequestInterception(true);
          p.on('request', req => {
            if (!req.frame() || req.frame()?.client !== client) {
              unknownTargetCount++;
              void req.abort().catch(e => { deliveryError=e; });
              return;
            }
            void Promise.resolve(handle({
              request: () => req,
              abort: () => req.abort(),
              fulfill: ({ contentType, headers, body }) => req.respond({status:200,contentType,headers,body}),
            })).catch(async e => { deliveryError=e; try { await req.abort(); } catch {} });
          });
        },
      };
      return {
        context: () => contextFacade,
        frames: () => p.frames(),
        mainFrame: () => p.mainFrame(),
        async goto(url,options) {
          await p.goto(url,options);
          if (unknownTargetCount || deliveryError) throw Error('Unproven CDP target or interception fallback; diagnostic stopped');
        },
        async waitForTimeout(ms) {
          await new Promise(r => setTimeout(r,ms));
          if (unknownTargetCount || deliveryError) throw Error('Unproven CDP target or interception fallback; diagnostic stopped');
        }
      };
    }};
  }};
}
