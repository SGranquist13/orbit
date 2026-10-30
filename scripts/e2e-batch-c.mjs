// Batch C: real git, routine, hand-off, lifecycle and notification paths. Never runs on import.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { sleep } from './e2e-harness.mjs';

export async function batchC({ h, ui, mkWs, selectWsInSidebar, withSettings, ensureInbox, ensureTeammates, reloadUi, withPack, openPacksDialog, closePacksDialog, scratch }) {
  const { invoke, js, waitFor, until, key, type } = h;
  // Every fixture adds a repo; each step removes the ones it made so later steps see only the main scratch repo.
  const made = [];
  const step = (name, fn, opts) => h.step(name, async () => {
    try { return await fn(); }
    finally { for (const id of made.splice(0)) await h.removeRepo(id).catch((e) => console.log(`      (could not remove temp repo ${id}: ${e.message})`)); }
  }, opts);
  const q = JSON.stringify;
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd, text) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-qm', text); return git(cwd, 'rev-parse', 'HEAD'); };
  const wsById = async id => (await invoke('list_workspaces')).find(w => w.id === id);
  const events = async id => (await invoke('load_events', { id })).map(e => e.event);
  const finished = async (id, count = 1) => {
    await until('successful turn settled', async () => (await events(id)).filter(e => e.type === 'turnCompleted').length >= count && (await wsById(id))?.status !== 'running', 180_000, 300);
    const done = (await events(id)).filter(e => e.type === 'turnCompleted')[count - 1];
    if (done.isError || done.interrupted) throw Error(done.error || 'Turn did not succeed');
  };
  const stop = async id => {
    if ((await wsById(id))?.status === 'running') await invoke('interrupt', { id });
    await until('turn stopped', async () => (await wsById(id))?.status !== 'running', 30_000, 250);
  };
  const configured = async (patch, fn) => {
    try { return await withSettings({ aiSuggestions: false, suggestionModel: 'haiku', defaultAgent: 'claude', defaultModelClaude: 'haiku', defaultProfile: '', modelWorkspaceName: 'off', modelRoutineSummary: 'default', modelTeammateReport: 'default', memorySuggest: 'off', pairDefault: false, turnChecks: 'off', installBeforeChecks: false, commitMessages: 'prompt', ...patch }, async () => { await reloadUi(); return fn(); }); }
    finally { await reloadUi(); }
  };
  const restarted = async (env, fn) => {
    await h.quit();
    try { await h.launch(env); await reloadUi(); return await fn(); }
    finally { await h.quit(); await h.launch(); await reloadUi(); }
  };
  const fixture = async name => {
    const dir = path.join(scratch, name + '-' + randomUUID().slice(0, 8));
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'e2e'); git(dir, 'config', 'user.email', 'e2e@example.com');
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'first\n' + 'unchanged\n'.repeat(20) + 'last\n');
    commit(dir, 'Initial fixture');
    const row = await invoke('add_repo', { path: dir });
    made.push(row.id);
    return { dir, repoId: row.id };
  };
  const open = async ws => { await reloadUi(); await waitFor('workspace row', `return !!document.querySelector('[data-workspace="${ws.id}"]')`, 10_000); await selectWsInSidebar(ws.name); };
  const fill = async (selector, value) => {
    await waitFor('input ready', `return !!document.querySelector(${q(selector)})`, 5000);
    await js(`const e = document.querySelector(${q(selector)}); const p = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${q(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }))`);
  };
  const select = async (selector, value) => {
    await waitFor('select ready', `return !!document.querySelector(${q(selector)})`, 5000);
    await js(`const e = document.querySelector(${q(selector)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${q(value)}); e.dispatchEvent(new Event('change', { bubbles: true }))`);
  };
  const clickText = async (selector, text) => {
    const el = `[...document.querySelectorAll(${q(selector)})].find(e => e.textContent.trim() === ${q(text)} && !e.disabled)`;
    await waitFor(text + ' ready', `return !!(${el})`, 10_000); await js(`${el}.click()`);
  };
  const runNow = async routine => {
    await reloadUi(); await key('3', { alt: true });
    await waitFor('Run now', `return !!document.querySelector(${q('[aria-label="Run ' + routine.name + ' now"]')})`, 10_000);
    await js(`document.querySelector(${q('[aria-label="Run ' + routine.name + ' now"]')}).click()`);
  };
  const routineInput = (repoId, name, action) => ({ repoId, name, action, schedule: { kind: 'daily', time: '03:00' }, agent: 'claude', model: 'haiku', mode: 'fresh', enabled: false });
  const runDone = async id => {
    const run = await until('routine finished', async () => { const [r] = await invoke('routine_runs', { routineId: id, limit: 1 }); return r && r.status !== 'running' ? r : null; }, 360_000, 1000);
    if (!['done', 'quiet'].includes(run.status) || !run.summary?.trim()) throw Error('Routine failed or lacks summary: ' + JSON.stringify(run));
    return run;
  };
  const cleanupRoutine = async routine => {
    for (const run of await invoke('routine_runs', { routineId: routine.id, limit: 20 })) {
      if (run.workspaceId && (await wsById(run.workspaceId))) {
        if (routine.action.kind === 'simplify') await invoke('simplify_cancel', { workspaceId: run.workspaceId });
        await stop(run.workspaceId);
      }
    }
    await invoke('delete_routine', { id: routine.id });
  };
  const teammate = (name, repoId, profile = null, readonly = false) => invoke('save_teammate', { input: { name, avatar: '', description: 'E2E task', agent: 'claude', model: 'haiku', profile, readonly, repos: [repoId], instructions: 'Only do the requested task. Reply in one word. Never ship or push.' } });
  const thread = async t => { await reloadUi(); await ensureTeammates(); await waitFor('teammate', `return !!document.querySelector('[data-teammate="${t.slug}"]')`, 10_000); await js(`document.querySelector('[data-teammate="${t.slug}"]').click()`); await waitFor('thread', `return !!document.querySelector('[data-teammate-thread="${t.slug}"]')`, 5000); };

  await step('auto-sync-clean', async () => configured({ syncMode: 'auto', syncIntervalMinutes: 1 }, async () => {
    const { dir, repoId } = await fixture('auto-clean');
    const ws = await mkWs('E2E auto clean', { repoId });
    fs.writeFileSync(path.join(ws.path, 'workspace.txt'), 'workspace\n');
    const old = commit(ws.path, 'Workspace change');
    fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
    const base = commit(dir, 'Advance base');
    await invoke('sync_now', { workspaceId: ws.id });
    await until('rebased and behind zero', async () => (await wsById(ws.id)).behind === 0 && git(ws.path, 'rev-parse', 'HEAD') !== old, 15_000, 300);
    git(ws.path, 'merge-base', '--is-ancestor', base, 'HEAD');
    if (!fs.existsSync(path.join(ws.path, 'workspace.txt')) || git(ws.path, 'status', '--porcelain')) throw Error('Rebase lost work or left dirty files');
  }));

  await step('auto-sync-conflict', async () => configured({ syncMode: 'auto', syncIntervalMinutes: 1 }, async () => {
    const { dir, repoId } = await fixture('auto-conflict');
    const ws = await mkWs('E2E auto conflict', { repoId });
    // Inbox rows require activity; the git conflict itself is created without an agent.
    await invoke('send_message', { id: ws.id, text: 'Reply OK. Do not use tools.' }); await finished(ws.id);
    fs.writeFileSync(path.join(ws.path, 'shared.txt'), 'workspace\n'); const head = commit(ws.path, 'Workspace line');
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'base\n'); commit(dir, 'Base line');
    await invoke('sync_now', { workspaceId: ws.id });
    const latest = await wsById(ws.id);
    if (!latest.syncConflicts.includes('shared.txt') || latest.behind !== 1 || git(ws.path, 'rev-parse', 'HEAD') !== head || git(ws.path, 'status', '--porcelain')) throw Error('Conflict was not aborted cleanly');
    for (const name of ['rebase-merge', 'rebase-apply']) if (fs.existsSync(git(ws.path, 'rev-parse', '--git-path', name))) throw Error('Rebase still in progress');
    await reloadUi(); await ensureInbox();
    const row = `[data-inbox-workspace="${ws.id}"]`;
    await waitFor('Needs sync reason', `return document.querySelector('${row}')?.innerText.includes('Needs sync')`, 10_000);
    await js(`document.querySelector('${row}').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
    await waitFor('agent resolve action', `return [...document.querySelectorAll('${row} button')].some(b => b.textContent.includes('Resolve conflicts'))`, 10_000);
  }));

  await step('overlap-detection', async () => configured({ syncMode: 'auto', syncIntervalMinutes: 1440, archiveOnMerge: false }, async () => {
    const trace = path.join(scratch, 'sync-' + randomUUID() + '.log');
    await restarted({ ORBIT_TEST_SYNC_TRACE: trace }, async () => {
      const { dir, repoId } = await fixture('overlap');
      // A local origin keeps origin/main at the pre-merge tip until the post-merge fetch.
      const origin = dir + '.git'; git(dir, 'clone', '--bare', dir, origin); git(dir, 'remote', 'add', 'origin', origin); git(dir, 'fetch', 'origin');
      const a = await mkWs('E2E overlap A', { repoId });
      const b = await mkWs('E2E overlap B', { repoId });
      const unrelated = await mkWs('E2E overlap unrelated', { repoId });
      fs.writeFileSync(path.join(a.path, 'shared.txt'), fs.readFileSync(path.join(a.path, 'shared.txt'), 'utf8').replace('first', 'A')); commit(a.path, 'Change first line');
      fs.writeFileSync(path.join(b.path, 'shared.txt'), fs.readFileSync(path.join(b.path, 'shared.txt'), 'utf8').replace('last', 'B')); commit(b.path, 'Change last line');
      fs.writeFileSync(path.join(unrelated.path, 'other.txt'), 'other\n'); commit(unrelated.path, 'Other change');
      const overlaps = await invoke('workspace_overlaps');
      if (!overlaps.some(o => [o.a, o.b].includes(a.id) && [o.a, o.b].includes(b.id) && o.files.includes('shared.txt'))) throw Error('Overlap missing');
      await open(a); await ui.openShip();
      await waitFor('Ship overlap line', `return [...document.querySelectorAll('aside p')].some(p => p.innerText.includes('Also edited in ${b.name}') && p.innerText.includes('shared.txt'))`, 10_000);
      git(dir, 'merge', '--ff-only', a.branch); git(dir, 'push', 'origin', 'main');
      fs.writeFileSync(trace, '');
      await invoke('test_after_local_merge', { workspaceId: a.id });
      await until('overlapping workspace syncs first', async () => fs.existsSync(trace) && fs.readFileSync(trace, 'utf8').trim().split(/\r?\n/)[0] === b.id, 20_000, 250);
      await until('overlap rebased onto merged base', async () => (await wsById(b.id)).behind === 0 && fs.readFileSync(path.join(b.path, 'shared.txt'), 'utf8').startsWith('A\n'), 20_000, 250);
      git(b.path, 'merge-base', '--is-ancestor', git(dir, 'rev-parse', 'main'), 'HEAD');
    });
  }));

  await step('simplify-routine', async () => configured({ simplifyModel: 'haiku', simplifyMaxCandidates: 1, syncMode: 'off' }, async () => {
    await restarted({ ORBIT_TEST_SIMPLIFY_SKIP_SHIP: '1' }, async () => {
      const { dir, repoId } = await fixture('simplify-routine');
      fs.writeFileSync(path.join(dir, 'duplicate.js'), 'function double(a) { return a + a; }\nfunction doubleAgain(a) { return a + a; }\nmodule.exports = { double, doubleAgain };\n'); commit(dir, 'Add duplicate functions');
      const routine = await invoke('save_routine', { input: routineInput(repoId, 'E2E Simplify', { kind: 'simplify' }) });
      try {
        await runNow(routine);
        const ws = await until('refactor workspace', async () => (await invoke('list_workspaces')).find(w => w.routineId === routine.id && w.branch.startsWith('refactor/')), 60_000, 300);
        const run = await runDone(routine.id);
        if (!run.summary.includes('reached ship stage')) throw Error('Simplify did not apply a candidate and reach shipping: ' + run.summary);
        const state = await invoke('simplify_state', { workspaceId: ws.id });
        if (!state.rows.some(r => r.status === 'applied') || state.candidates.length > 1) throw Error('Expected one applied candidate');
        if ((await events(ws.id)).some(e => e.type === 'userMessage' && e.skill === 'shipkit:ship')) throw Error('Budget guard allowed a shipping turn');
      } finally { await cleanupRoutine(routine); }
    });
  }));

  await step('routine-skill-action', async () => configured({}, async () => withPack(async () => {
    const { repoId } = await fixture('routine-skill');
    const routine = await invoke('save_routine', { input: routineInput(repoId, 'E2E skill action', { kind: 'skill', skillId: 'e2epack:hello', args: '' }) });
    try {
      await runNow(routine); const run = await runDone(routine.id);
      const evs = await events(run.workspaceId);
      if (!evs.some(e => e.type === 'userMessage' && e.skill === 'e2epack:hello') || !evs.some(e => e.type === 'message' && /hello/i.test(e.text))) throw Error('Routine did not execute the installed skill');
    } finally { await cleanupRoutine(routine); }
  })));

  await step('routine-thread-clock', async () => configured({}, async () => {
    const { repoId } = await fixture('thread-clock'); const owner = await teammate('E2E Clock', repoId);
    let routine;
    try {
      await thread(owner); await fill(`[data-teammate-thread="${owner.slug}"] textarea`, 'Reply CLOCK. Do not use tools.');
      await js(`document.querySelector('[data-schedule-button]').click()`);
      await select('[data-schedule-popover] select[aria-label="When"]', 'once');
      // Same real 30-second scheduler path as routine-scheduler-tick, with no Run now call.
      const date = new Date(Math.ceil((Date.now() + 60_000) / 60_000) * 60_000);
      const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      await fill('[data-schedule-popover] input[aria-label="Date and time"]', local);
      await clickText('[data-schedule-popover] button', 'Schedule');
      routine = await until('owned routine saved', async () => (await invoke('list_routines')).find(r => r.teammate === owner.slug), 10_000, 250);
      if (routine.model !== 'haiku' || routine.schedule.kind !== 'once' || routine.schedule.at !== local) throw Error('Clock did not persist owner schedule/model');
      await runDone(routine.id);
      await waitFor('Scheduled task in thread', `return !!document.querySelector('[data-teammate-thread="${owner.slug}"] [data-origin="routine"]')`, 30_000);
      const [task] = await invoke('teammate_tasks', { slug: owner.slug });
      if (task.originKind !== 'routine' || task.originRef !== routine.name) throw Error('Scheduled task owner/origin missing');
      if ((await invoke('list_routines')).find(r => r.id === routine.id)?.enabled) throw Error('Once routine stayed enabled');
    } finally {
      // A save may succeed even if the following assertion fails before routine is assigned.
      const owned = (await invoke('list_routines')).filter(r => r.teammate === owner.slug);
      for (const r of owned) await cleanupRoutine(r);
      await invoke('delete_teammate', { slug: owner.slug });
    }
  }));

  const handoff = async role => {
    const { repoId } = await fixture('handoff-' + role);
    const builder = await teammate('E2E Builder ' + role, repoId, 'shipkit:builder');
    // Default chips prefer the bundled role slug. Override that definition temporarily so the
    // actual Reviewer chip points at Haiku, then restore the previous definition in finally.
    const original = (await invoke('list_teammates')).find(t => t.slug === role);
    const target = await invoke('save_teammate', { input: { ...original, slug: role, agent: 'claude', model: 'haiku', repos: [repoId], profile: 'shipkit:' + role, readonly: role === 'reviewer', instructions: 'This is a role hand-off probe. Do not ship or push. Reply READY.' } });
    let source, dest;
    try {
      const sent = await invoke('teammate_send', { slug: builder.slug, text: 'Write HANDOFF.txt containing ready; do not commit or ship; reply DONE.', repoId, newTask: true });
      source = await until('Builder workspace', () => wsById(sent.workspaceId), 20_000, 300); await finished(source.id);
      const task = await until('Builder task done', async () => (await invoke('teammate_tasks', { slug: builder.slug })).find(t => t.status === 'done'), 60_000, 500);
      if (fs.readFileSync(path.join(source.path, 'HANDOFF.txt'), 'utf8').trim() !== 'ready') throw Error('Builder file missing');
      // Ensure the branch tip exists even if the user's save-point setting was disabled.
      if (git(source.path, 'status', '--porcelain')) commit(source.path, 'Builder task');
      const tip = git(source.path, 'rev-parse', 'HEAD');
      const known = new Set((await invoke('list_workspaces')).map(w => w.id));
      await thread(builder);
      if (role === 'reviewer') {
        await waitFor('Reviewer hand-off chip', `return !!document.querySelector('[data-handoff-to="${target.slug}"]')`, 10_000);
        await js(`document.querySelector('[data-handoff-to="${target.slug}"]').click()`);
      } else await select('[data-handoff-chips] select[aria-label="Hand to a teammate"]', target.slug);
      const child = await until('target task created', async () => (await invoke('teammate_tasks', { slug: target.slug })).find(t => t.parentTaskId === task.id), 30_000, 100);
      dest = await wsById(child.workspaceId);
      // Stop as soon as the turn starts: especially Shipper must never run the shipping skill.
      await until('hand-off turn starts', async () => (await events(dest.id)).some(e => e.type === 'userMessage' && /handed this/i.test(e.text)), 20_000, 100);
      await stop(dest.id);
      if (role === 'reviewer') {
        if (dest.id === source.id || known.has(dest.id)) throw Error('Reviewer did not get a new workspace');
        git(dest.path, 'merge-base', '--is-ancestor', tip, 'HEAD');
        const profile = (await invoke('list_profiles', { workspaceId: dest.id })).find(p => p.id === dest.profile);
        if (!profile?.readonly || dest.profile !== 'shipkit:reviewer' || fs.readFileSync(path.join(dest.path, 'HANDOFF.txt'), 'utf8').trim() !== 'ready') throw Error('Reviewer tip/read-only role missing');
      } else {
        const after = await invoke('list_workspaces');
        if (dest.id !== source.id || dest.path !== source.path || dest.profile !== 'shipkit:shipper' || after.some(w => !known.has(w.id))) throw Error('Shipper did not reuse workspace and switch role');
        if ((await events(dest.id)).some(e => e.type === 'userMessage' && e.skill === 'shipkit:ship')) throw Error('Shipper started ship');
      }
    } finally {
      if (dest) await stop(dest.id); if (source) await stop(source.id);
      if (original.overridden) await invoke('save_teammate', { input: original });
      else await invoke('delete_teammate', { slug: target.slug });
      await invoke('delete_teammate', { slug: builder.slug });
    }
  };
  await step('handoff-reviewer-branch-tip', async () => configured({ saveCommits: true }, () => handoff('reviewer')));
  await step('handoff-shipper-reuse', async () => configured({ saveCommits: true }, () => handoff('shipper')));

  await step('worktree-setup-failure', async () => configured({ setupTimeoutMinutes: 1 }, async () => {
    const { repoId } = await fixture('setup-fail'); const before = await invoke('get_repo_scripts', { repoId });
    try {
      for (const [kind, script] of [['failed', 'echo SETUP_LAST_LINE\nexit 1'], ['timedOut', 'echo SETUP_LAST_LINE\nnode -e "setTimeout(()=>{},90000)"']]) {
        await invoke('set_repo_scripts', { repoId, scripts: { ...before, setupScript: script } });
        // Keep the scripts event store alive across creation, including a fast exit-1 setup.
        const ws = await mkWs('E2E setup ' + kind, { repoId });
        await waitFor('setup workspace row', `return !!document.querySelector('[data-workspace="${ws.id}"]')`, 10_000);
        await selectWsInSidebar(ws.name);
        await invoke('send_message', { id: ws.id, text: 'Reply DELIVERED. Do not use tools.' });
        await finished(ws.id);
        const state = await js(`return window.__ORBIT_SCRIPTS__?.().setup[${q(ws.id)}]`);
        if (state?.status !== kind) throw Error('Wrong setup result: ' + JSON.stringify(state));
        await waitFor('single setup failure with tail in chat', `return document.querySelectorAll('[data-setup-failure]').length === 1 && document.querySelector('[data-setup-failure]')?.innerText.includes('SETUP_LAST_LINE')`, 10_000);
        const evs = await events(ws.id);
        if (evs.filter(e => e.type === 'userMessage').length !== 1 || !/DELIVERED/i.test(await ui.lastMessage())) throw Error('First message lost or duplicated');
        // Reselecting must not append another failure card or replay the first message.
        await selectWsInSidebar(ws.name); await sleep(500);
        if (await js(`return document.querySelectorAll('[data-setup-failure]').length`) !== 1) throw Error('Setup failure repeated');
      }
    } finally { await invoke('set_repo_scripts', { repoId, scripts: before }); }
  }));

  await step('agents-die-with-orbit', async () => configured({}, async () => {
    if (process.platform !== 'win32') return console.log('      skipped: Windows crash lifecycle test');
    const { repoId } = await fixture('crash-lifecycle');
    const ws = await mkWs('E2E crash child', { repoId });
    await open(ws);
    // Query descendants by parent PID before the crash; no broad command-line kills are used.
    const processes = () => JSON.parse(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CreationDate)'], { encoding: 'utf8', timeout: 5000 }));
    let killed = false;
    try {
      await invoke('send_message', { id: ws.id, text: 'Count slowly to 50, one number per line; no tools.' });
      await waitFor('long turn streaming', `return !!document.querySelector('.streaming-caret')`, 60_000);
      const rootPid = h.processId(); const all = processes(); const ids = new Set([rootPid]);
      for (let n = 0; n < all.length; n++) for (const p of all) if (ids.has(p.ParentProcessId)) ids.add(p.ProcessId);
      const children = all.filter(p => ids.has(p.ProcessId) && /^(claude|codex|node)\.exe$/i.test(p.Name));
      if (!children.length) throw Error('No live agent descendants were recorded');
      fs.writeFileSync(path.join(scratch, 'crash-child-pids.json'), JSON.stringify(children, null, 2));
      if ((await wsById(ws.id))?.status !== 'running') throw Error('Long turn ended before the crash; retry the lifecycle probe');
      const crashAt = Date.now();
      execFileSync('taskkill', ['/F', '/PID', String(rootPid)], { stdio: 'pipe' }); killed = true;
      await until('recorded agent descendants dead within 10 seconds', async () => {
        const live = processes(); return children.every(c => !live.some(p => p.ProcessId === c.ProcessId && p.CreationDate === c.CreationDate));
      }, 10_000, 200);
      if (Date.now() - crashAt > 10_000) throw Error('Agent cleanup exceeded the 10-second crash deadline');
    } finally {
      // Cleanup runs only after the assertion, so it cannot make the death check pass.
      if (killed) { await h.quit(); await h.launch(); await reloadUi(); }
      else await stop(ws.id);
    }
    await open(ws);
    const count = (await events(ws.id)).filter(e => e.type === 'turnCompleted').length;
    await invoke('send_message', { id: ws.id, text: 'Reply RESUMED. Do not use tools.' }); await finished(ws.id, count + 1);
    if (!/RESUMED/i.test(await ui.lastMessage())) throw Error('App did not resume after crash');
  }));

  await step('os-notification-hook', async () => configured({ notifications: true, notifyOnlyUnfocused: true }, async () => {
    const file = path.join(scratch, 'notifications-' + randomUUID() + '.jsonl');
    await restarted({ ORBIT_TEST_NOTIFICATIONS: file }, async () => {
      const { repoId } = await fixture('os-notification');
      const ws = await mkWs('E2E OS notification', { repoId }); await open(ws);
      const { windowId, bounds } = await h.cdp('Browser.getWindowForTarget');
      try {
        await h.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
        await invoke('send_message', { id: ws.id, text: 'Reply NOTIFIED. Do not use tools.' }); await finished(ws.id);
        const line = await until('OS notification JSON line', async () => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l)).find(l => l.title === ws.name), 10_000, 200);
        if (!/Finished/.test(line.body) || JSON.stringify(line).includes('NOTIFIED')) throw Error('Wrong notification payload');
      } finally { await h.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }); if (bounds.windowState === 'normal') await h.cdp('Browser.setWindowBounds', { windowId, bounds }); }
    });
  }));

  await step('push-notification-body', async () => configured({ remoteEnabled: true, remotePush: true, remotePort: 47939 }, async () => {
    const posts = [];
    const server = http.createServer((req, res) => { let body = ''; req.on('data', b => { body += b; }); req.on('end', () => { try { posts.push({ method: req.method, body: JSON.parse(body) }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":{"status":"ok"}}'); } catch { res.writeHead(400); res.end(); } }); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      await restarted({ ORBIT_TEST_EXPO_URL: `http://127.0.0.1:${server.address().port}/push` }, async () => {
        const { repoId } = await fixture('push-notification');
        const ws = await mkWs('E2E private push', { repoId });
        await invoke('send_message', { id: ws.id, text: 'Reply SECRET_TRANSCRIPT_C. Do not use tools.' }); await finished(ws.id);
        const post = await until('Expo POST', async () => posts.find(p => p.body.data?.workspaceId === ws.id), 15_000, 200);
        if (post.method !== 'POST' || post.body.title !== ws.name || !/Finished/.test(post.body.body) || JSON.stringify(post.body).includes('SECRET_TRANSCRIPT_C')) throw Error('Push body leaked text or omitted workspace/status');
        if (Object.keys(post.body).sort().join(',') !== 'body,data,sound,title,to' || Object.keys(post.body.data).join(',') !== 'workspaceId') throw Error('Unexpected push fields');
      });
    } finally { await new Promise(resolve => server.close(resolve)); }
  }));

  await step('confirm-dialog-paths', async () => configured({}, async () => withPack(async () => {
    const { repoId } = await fixture('confirm-paths');
    const ws = await mkWs('E2E confirm archive', { repoId }); await open(ws); await ui.openShip();
    await h.autoConfirm(false); await js('window.__ORBIT_CONFIRMS__ = []');
    try {
      await js(`document.querySelector('aside button[title="Archive workspace"]').click()`);
      await until('archive prompt recorded', async () => (await js('return window.__ORBIT_CONFIRMS__')).length === 1, 5000, 100);
      let pr = null;
      // pr_status rejects a repo with no remote; that is the normal local scratch setup.
      let hasRemote = false; try { hasRemote = !!git(ws.path, 'remote', 'get-url', 'origin'); } catch {}
      if (hasRemote) pr = await invoke('pr_status', { id: ws.id });
      if (!pr) console.log('      skipped: merge confirmation requires a PR; local scratch has no remote');
      else { await clickText('aside button', 'Squash & merge'); }
      await openPacksDialog();
      await js(`const row = [...document.querySelectorAll('section div')].find(d => d.textContent.includes('e2e-pack') && d.querySelector('button[title="Remove pack"]')); row.querySelector('button[title="Remove pack"]').click()`);
      await until('remove prompt recorded', async () => (await js('return window.__ORBIT_CONFIRMS__')).some(p => p.okLabel === 'Remove'), 5000, 100);
      const prompts = await js('return window.__ORBIT_CONFIRMS__');
      if (!prompts.some(p => p.message === `Archive "${ws.name}" and delete its worktree?\n\nThe branch ${ws.branch} is kept.` && p.okLabel === 'Archive') || !prompts.some(p => p.message === 'Remove the e2e-pack pack? Its folder is deleted.' && p.okLabel === 'Remove')) throw Error('Unexpected confirmation text: ' + JSON.stringify(prompts));
      if (pr && !prompts.some(p => p.message === `Squash-merge #${pr.number} into the base branch?` && p.okLabel === 'Merge')) throw Error('Missing merge confirmation');
      if (!(await wsById(ws.id)) || !(await invoke('list_packs')).some(p => p.name === 'e2e-pack')) throw Error('Declined confirmation mutated state');
      await closePacksDialog();
    } finally { await h.autoConfirm(false); await key('Escape'); }
  })));
}
