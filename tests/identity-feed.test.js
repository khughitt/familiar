import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { themeSet } from '../src/observe/context.js';
import { TINY_PNG } from './helpers/fixture.js';
import { fileURLToPath } from 'node:url';
import { loadThemePack } from 'familiar-theme';
import { identityFeed } from '../src/bus/identity-feed.js';
import { parseIdentities } from '../src/bus/pins.js';
import { identityColors } from '../src/theme/ramp.js';
import { slotForColor } from '../src/protocol/slot-hues.js';
import { preloadedThemes, writeTheme } from './helpers/themes.js';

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
  paths: null, // only a point read opens the theme's files
  themes: preloadedThemes({fixture: pack}), catalog: parseIdentities('identities: []'),
  tone: { mode: 'dark', satScale: 0.6 }, motionPolicy: 'reduced',
});
/** @param {Partial<Parameters<typeof identityFeed>[0]>} [options] */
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
  for (const [state,motion,ttl] of /** @type {[string, string, number?][]} */ ([['idle','breathe'],['working','pulse'],['needs-input','pulse'],['needs-approval','flash'],['done','static',8000],['error','flash',30000]])) {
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

test('a replacement after metadata load keeps the old label and faults the portrait', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'fam-feed-swap-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const paths = { userThemesDir: tmp, themesDir: tmp };
  const config = { themeId: 'fixture', families: {} };
  const dir = writeTheme(tmp, 'fixture');
  const point = themes => feed({ agentId: root.id, context: { ...context(), paths, themes } });
  const themes = themeSet({ paths, config });
  const load = themes.load;
  themes.load = async (ids, options) => {
    await load(ids, options);
    await rename(dir, dir + '-previous');
    writeTheme(tmp, 'fixture');
    const descriptor = join(dir, 'theme.yaml');
    await writeFile(descriptor, (await readFile(descriptor, 'utf8')).replace('label: Pip','label: New Pip'));
    await writeFile(join(dir, 'sprites/pip/error.png'), TINY_PNG());
  };
  const [old] = (await point(themes)).agents;
  assert.equal(old.identity.label, 'Pip');
  assert.equal(old.issue, 'portrait-unavailable');
  assert.equal(old.portrait, null);
  const [fresh] = (await point(themeSet({ paths, config }))).agents;
  assert.equal(fresh.identity.label, 'New Pip');
  assert.equal(fresh.portrait.data, TINY_PNG().toString('base64'));
});

test('metadata and portrait come from one installation even when an update rolls back', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'fam-feed-rollback-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const paths = { userThemesDir: tmp, themesDir: tmp };
  const dir = writeTheme(tmp, 'fixture');
  const next = writeTheme(join(tmp, 'stage'), 'fixture');
  const descriptor = join(next, 'theme.yaml');
  await writeFile(descriptor, (await readFile(descriptor, 'utf8')).replace('label: Pip', 'label: New Pip'));
  await writeFile(join(next, 'sprites/pip/error.png'), TINY_PNG());
  const original = (await readFile(join(dir, 'sprites/pip/error.png'))).toString('base64');
  const themes = themeSet({ paths, config: { themeId: 'fixture', families: {} },
    loadPack: async (path, options) => {
      await rename(dir, dir + '-previous');
      await rename(next, dir);
      try { return await loadThemePack(path, options); }
      finally {
        await rename(dir, next);
        await rename(dir + '-previous', dir);
      }
    },
  });
  const [row] = (await feed({ agentId: root.id, context: { ...context(), paths, themes } })).agents;
  if (row.portrait) {
    assert.deepEqual([row.identity.label, row.portrait.data], ['Pip', original]);
  } else {
    assert.equal(row.issue, 'portrait-unavailable');
  }
});
