import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadThemePack } from 'familiar-theme';
import { identityFeed } from '../src/bus/identity-feed.js';
import { parseIdentities } from '../src/bus/pins.js';
import { identityColors } from '../src/theme/ramp.js';
import { slotForColor } from '../src/protocol/slot-hues.js';
import { preloadedThemes } from './helpers/themes.js';

const pack = await loadThemePack(fileURLToPath(new URL('./fixtures/theme-pack', import.meta.url)));
const cwd = '/project';
const processHandle = { platform: 'linux', host: 'test', bootId: 'boot', pid: 101, start: '2' };
const root = { id: 'codex:r', sessionId: 'r', scope: 'session', process: processHandle, cwd, state: 'working', updatedAt: 10 };
const worker = { ...root, id: 'codex:w', sessionId: 'w', root: root.id, scope: 'worker', state: 'error', updatedAt: 20 };
const session = {
  agentId: root.id, sessionId: 'r', cwd, projectKey: 'project', project: 'Project', projectColor: '#bc8369',
  family: null, role: null, repositoryRoot: null, repoRoot: null, remote: null,
  basis: { generation: 'gen', agentId: root.id, cwd, process: processHandle },
};
const snapshot = (...rows) => ({ generation: 'gen', agents: Object.fromEntries(rows.map(row => [row.id, row])) });
const context = () => ({
  themes: preloadedThemes({fixture: pack}), catalog: parseIdentities('identities: []'),
  tone: { mode: 'dark', satScale: 0.6 }, motionPolicy: 'reduced',
});
const feed = (options = {}) => identityFeed({
  context: context(), snapshot: snapshot(root, worker), sessions: {r: session}, now: 50, ...options,
});

test('workers inherit only their named root identity; rows sort by complete ID and carry current cues', async () => {
  const tie = { ...worker, id: 'codex:z', state: 'done' };
  const {agents} = await feed({snapshot: snapshot(tie, worker, root), mode: 'light'});
  assert.deepEqual(agents.map(r => [r.agentId,r.state,r.motion]), [
    [root.id,'done','static'], [worker.id,'error','flash'], [tie.id,'done','static'],
  ]);
  const color = identityColors({slot:slotForColor(session.projectColor), projectColor:session.projectColor}, {mode:'light',satScale:0.6});
  for (const row of agents) {
    assert.equal(row.identity.label, 'Pip');
    assert.equal(row.identity.member, 'pip');
    assert.equal(row.identity.theme, 'fixture');
    assert.deepEqual(row.identity.color, color);
    assert.equal(row.motionPolicy,'reduced');
    assert.equal(row.issue,null);
    assert.equal(Object.hasOwn(row,'portrait'),false);
  }
});

test('expired effective state uses idle, including the exact expiry instant', async () => {
  for (const [state,motion,ttl] of [['idle','breathe'],['working','pulse'],['needs-input','pulse'],['needs-approval','flash'],['done','static',8000],['error','flash',30000]]) {
    const source = snapshot({...root,state,updatedAt:100});
    const before = await feed({snapshot:source,now:ttl ? 99+ttl : 100});
    assert.deepEqual([before.agents[0].state,before.agents[0].motion],[state,motion]);
    if (ttl) assert.equal((await feed({snapshot:source,now:100+ttl})).agents[0].state,'idle');
  }
});

test('unmatched, colliding and superseded roots retain state without another identity', async () => {
  for (const source of [
    {...snapshot(root,worker),generation:'recreated'},
    snapshot({...root,process:null},worker),snapshot({...root,cwd:'/moved'},worker),
    snapshot({...root,process:{...processHandle,start:'3'}},worker),
    snapshot(root,worker,{...root,id:'pi:r'}),snapshot(worker),
  ]) {
    const {agents} = await feed({snapshot:source});
    assert.ok(agents.length);
    assert.ok(agents.every(r => r.identity === null && r.issue === 'identity-unavailable'));
  }
  assert.equal((await feed({snapshot:snapshot(root)})).agents[0].identity.label,'Pip');
  assert.deepEqual(await feed({snapshot:null}),{schema:1,agents:[]});
  assert.deepEqual(await feed({agentId:'codex:gone'}),{schema:1,agents:[]});
});

test('a missing family theme or an older unresolved record affects only its own root', async () => {
  const other = {...root,sessionId:'b',id:'pi:b'};
  const ctx = context();
  ctx.themes.families = {other:'missing'};
  const second = {...session,agentId:other.id,family:'other',basis:{...session.basis,agentId:other.id}};
  const opts = {snapshot:snapshot(other,root),sessions:{r:session,b:second},context:ctx};
  const {agents} = await feed(opts);
  assert.deepEqual(agents.map(r => r.issue),[null,'identity-unavailable']);
  delete second.repositoryRoot;
  second.family = null;
  assert.equal((await feed(opts)).agents[1].identity,null);
});
