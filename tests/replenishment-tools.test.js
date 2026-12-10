const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file),'utf8');

test('tools entry point pins the reviewed companion and does not start a batch or action on load', () => {
  const html = read('replenishment-tools.html');
  const scripts = [...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map(x=>x[1]);
  assert.deepEqual(scripts, ['replenishment-tools/start.mjs']);
  const boot = read(scripts[0]);
  assert.match(boot, /const teamExtensionId = 'niiipekicfibonfnmabajaaglamlhenk';/);
  assert.match(boot, /chromeSiteTransport\(teamExtensionId\)/);
  assert.doesNotMatch(boot, /searchParams|\.getItem\(|\.setItem\(|\.sendMessage\(|\.click\(/);
});

test('only five document actions are exposed; a paid shipment or a sent email is not an action', async () => {
  const {actionIds,receipt}=await import('../replenishment-tools/actions.mjs');
  assert.deepEqual(actionIds,['format4x6','downloadVerified','postDownloads','exportZip','outlookDraft']);
  for (const n of [5,6]) {
    const all={expected:n,palletVerified:n,bolVerified:n+1,bolCovered:n};
    assert.deepEqual(receipt('postDownloads',all,true),all);
    assert.equal(receipt('postDownloads',{...all,bolCovered:n-1},true),null);
    assert.equal(receipt('postDownloads',{...all,bolVerified:n},true),null);
  }
});
