import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./SnapshotService.jsx', import.meta.url), 'utf8')
  .replace(/^import .*;\s*$/gm, '').replace('export class SnapshotService', 'class SnapshotService')
  + '\nthis.SnapshotService = SnapshotService;';
const learnerId='learner-fixture', lessonKey='safe-restart', sessionId='device-fixture';
const snapshot={learnerId, lessonKey, sessionId, currentPhase:'test'};
const key='atomic_snapshot:'+learnerId+':'+lessonKey;
function fixture({ status=200 }={}) {
  const rows=new Map(); const calls=[];
  const ctx={
    window:{ location:{search:''} }, URLSearchParams, console,
    shouldUseAccountPersistence:()=>true,
    localStorage:{getItem:k=>rows.get(k),setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)},
    async fetch(url, opts) {
      calls.push({url,method:opts.method});
      assert.ok(rows.has(key),'local checkpoint remains until server responds');
      return new Response(JSON.stringify(status===409?{code:'SNAPSHOT_OWNERSHIP_LOST'}:{ok:status===200}),{status});
    },
  };
  vm.runInNewContext(source,ctx);
  const service=new ctx.SnapshotService({learnerId, lessonKey, sessionId,
    supabaseClient:{auth:{getSession:async()=>({data:{session:{access_token:'fixture-token'}}})}},
  });
  assert.equal(service.adoptTransferredSnapshot(snapshot),true);
  return { service, rows, calls };
}

test('restart without a protected owner never deletes the saved work', async () => {
  const {service,rows,calls}=fixture();
  assert.equal((await service.deleteSnapshot({confirmExecutionOwner:true})).ok,false);
  assert.deepEqual(JSON.parse(rows.get(key)),snapshot);
  assert.equal(calls.length,0);
});

test('a failed or fenced server reset keeps local and in-memory progress', async () => {
  for(const status of [409,500]) {
    const {service,rows,calls}=fixture({status});
    service.bindExecutionOwner({executionSessionId:'execution-fixture',browserSessionId:sessionId});
    assert.equal((await service.deleteSnapshot({confirmExecutionOwner:true})).ok,false);
    assert.equal(service.currentPhase,'test');
    assert.deepEqual(JSON.parse(rows.get(key)),snapshot);
    assert.equal(calls.length,1);
  }
});

test('a successful protected reset clears just the saved checkpoint', async () => {
  const {service,rows,calls}=fixture();
  service.bindExecutionOwner({executionSessionId:'execution-fixture',browserSessionId:sessionId});
  assert.equal((await service.deleteSnapshot({confirmExecutionOwner:true})).ok,true);
  assert.equal(service.currentPhase,null);
  assert.equal(rows.has(key),false);
  assert.match(calls[0].url,/require_execution_owner=1/);
  assert.equal(calls[0].method,'DELETE');
});
