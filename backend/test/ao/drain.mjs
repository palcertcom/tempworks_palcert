// Synthetic snapshots matching a PG18 preloaded scheduler, plus fail-closed controls.
import assert from 'node:assert/strict';
import { classifyDrain, readDrain } from '../../scripts/ops/ao1/drain.mjs';

const profile = 'managed-18';
const base = {
  prepared: 0, major: 18, noCron: true, pid: 123, kind: 'pg_cron launcher', owner: 'postgres',
  privileged: true, replication: true, foreign: true, state: null, noXact: true, locked: false,
};
const evaluate = (diff) => classifyDrain([{ ...base, ...diff }], profile);
assert.deepEqual(evaluate({}), {sessions:0,prepared:0,scheduler:true,clear:true});
assert.equal(evaluate({state:'idle'}).clear,true);
assert.equal(evaluate({pid:null}).clear,true);
assert.equal(evaluate({pid:null,prepared:1}).clear,false);
assert.throws(()=>classifyDrain([],profile),/DRAIN_SAMPLE/);
const controls = [
  {kind:'client backend',application_name:'pg_cron launcher'}, {kind:null}, {kind:'pg_cron worker'},
  {kind:'parallel worker'}, {kind:'logical replication worker'}, {kind:'unknown'},
  {owner:'other'}, {owner:null}, {major:16}, {privileged:false}, {replication:false}, {foreign:false},
  {state:'active'}, {state:'idle in transaction'}, {noXact:false}, {locked:true}, {noCron:false},
  {noCron:null}, {prepared:1}, {locked:null}, {noXact:null}, {privileged:null}
];
for (const diff of controls) assert.equal(evaluate(diff).clear,false,JSON.stringify(diff));
for (const other of [16,18,'ordered-18',undefined]) assert.equal(classifyDrain([base],other).clear,false);
for (const kind of ['client backend',null,'pg_cron launcher','pg_cron worker']) {
  assert.equal(classifyDrain([base,{...base,pid:456,kind}],profile).clear,false);
}
const sample = [base];
const queries=[];
const fake = {async query(sql){queries.push(sql);return {rows:sample}}};
assert.equal((await readDrain(fake,profile)).clear,true);
sample.push({...base,pid:789,kind:'client backend'});
assert.equal((await readDrain(fake,profile)).clear,false);
assert.equal(queries.length,4);
assert.match(queries[0],/pg_stat_clear_snapshot/);
assert.equal(queries[0],queries[2]);
assert.match(queries[1],/pg_catalog.pg_stat_activity/);
assert.doesNotMatch(queries[1],/application_name/);
console.log('PASS launcher, empty, masked, real clients, cron workers, locks, prepared, drift and repeated samples');
