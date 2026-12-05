import { test, expect } from 'vitest';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

test('relinking invalidates cached quota even when the new credential has the same label', async () => {
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const {userId,client}=await registerAndSeedAgy(app,'quota_relink');
    const prior=app.ctx.db.updateAgyProfile(userId,{authMethod:'gemini-api-key',accountLabel:'Shared display label',encryptedApiKey:'old-test-key'});
    const fetchedAt=Math.max(Date.now(),prior.lastVerifiedAt??0);
    app.ctx.db.saveQuotaSnapshot({userId,status:'ok',buckets:[],rawSummary:'old-scope-only',errorMessage:null,fetchedAt});
    expect(app.ctx.quotaService.getCachedOrUnavailable(userId).rawSummary).toBe('old-scope-only');
    const next=app.ctx.db.updateAgyProfile(userId,{encryptedApiKey:'new-test-key'});
    expect(next.updatedAt).toBeGreaterThan(prior.updatedAt);
    expect(app.ctx.db.getQuotaSnapshot(userId)).toBeNull();
    const reading=await client.request<{quota:{rawSummary:string|null;status:string}}>('GET','/api/quota');
    expect(reading.data.quota).toMatchObject({rawSummary:null,status:'unavailable'});
  } finally {await app.cleanup();}
});
