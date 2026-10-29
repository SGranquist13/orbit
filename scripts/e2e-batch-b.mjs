// Batch B uses only ordinary UI/backend paths. Importing this module never launches the app.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { E2E_CODEX_MODEL, sleep } from './e2e-harness.mjs';

export async function batchB({ h, ui, mkWs, selectWsInSidebar, withSettings, openSettingsView, closeSettingsView, ensureInbox, reloadUi, scratch, solidPng }) {
  const { step, invoke, js, waitFor, until, key, type } = h;
  const q = JSON.stringify;
  const cheap = { aiSuggestions: false, suggestionModel: 'haiku', memorySuggest: 'off', pairDefault: false, turnChecks: 'off', defaultProfile: '', installBeforeChecks: false, modelGoalJudge: 'off' };
  // update_settings persists backend state; reload also refreshes the ordinary frontend settings store.
  const configured = async (patch, fn) => {
    try { return await withSettings(patch, async () => { await reloadUi(); return fn(); }); }
    finally { await reloadUi(); }
  };
  const scenario = fn => configured(cheap, fn);
  const events = async id => (await invoke('load_events', { id })).map(e => e.event);
  const workspace = async id => (await invoke('list_workspaces')).find(w => w.id === id);
  const finished = async (id, count = 1) => {
    await until('turn completed and workspace settled', async () => (await events(id)).filter(e => e.type === 'turnCompleted').length >= count && (await workspace(id))?.status !== 'running', 180_000, 250);
    const end = (await events(id)).filter(e => e.type === 'turnCompleted')[count - 1];
    if (end.isError) throw new Error(end.error || 'Agent turn failed');
  };
  const stop = async id => {
    if ((await workspace(id))?.status === 'running') await invoke('interrupt', { id });
    await until('workspace stopped', async () => (await workspace(id))?.status !== 'running', 30_000, 200);
  };
  const click = async (scope, text) => {
    const expr = `[...document.querySelectorAll(${q(scope + ' button')})].find(b => b.textContent.trim() === ${q(text)} && !b.disabled)`;
    await waitFor(text + ' button ready', `return !!(${expr})`, 10_000);
    await js(`${expr}.click()`);
  };
  const fill = async (selector, value) => {
    await waitFor('field ready', `return !!document.querySelector(${q(selector)})`, 10_000);
    await js(`document.querySelector(${q(selector)}).focus()`);
    await key('a', { ctrl: true });
    await type(String(value));
  };
  const select = async (selector, value) => {
    await waitFor('select ready', `return !!document.querySelector(${q(selector)}) && !document.querySelector(${q(selector)}).disabled`, 10_000);
    await js(`const s = document.querySelector(${q(selector)}); if (![...s.options].some(o => o.value === ${q(value)})) throw Error('Missing option'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${q(value)}); s.dispatchEvent(new Event('change', { bubbles: true }))`);
  };
  const openWs = async (name, extra = {}) => {
    const ws = await mkWs(name, extra);
    await waitFor('sidebar workspace row', `return !!document.querySelector('[data-workspace="${ws.id}"]')`, 10_000);
    await selectWsInSidebar(ws.name);
    return ws;
  };
  const send = async text => {
    await fill('textarea[placeholder*="Claude"], textarea[placeholder*="Codex"]', text);
    await key('Enter');
  };
  const openCode = async (ws, filename) => {
    await selectWsInSidebar(ws.name);
    await js(`document.querySelector('button[title^="Open in Code"]').click()`);
    await waitFor('linked Code root', `return !!document.querySelector('[data-code-view] [aria-label="Editor mode"]')`, 10_000);
    await waitFor('fixture in explorer', `return !!document.getElementById(${q('file-' + filename)})`, 10_000);
    await js(`document.getElementById(${q('file-' + filename)}).click()`);
    const expected = fs.readFileSync(path.join(ws.path, filename), 'utf8').trim();
    await waitFor('fixture loaded', `const c = document.querySelector('[data-code-view] .cm-content'); return !!c?.offsetParent && c.textContent.trim() === ${q(expected)}`, 10_000);
  };
  const leaveCode = async () => { if (await js(`return !!document.querySelector('[data-code-view]')`)) await key('1', { alt: true }); };
  const inboxRow = id => `[data-inbox-workspace="${id}"]`;
  const inboxTab = async text => {
    await ensureInbox();
    // Needs you includes a live count in its button text.
    await js(`[...document.querySelectorAll('header button')].find(b => b.textContent.trim().startsWith(${q(text)})).click()`);
  };
  const goalCard = objective => `[...document.querySelectorAll('button')].find(b => b.textContent === ${q(objective)})?.parentElement.parentElement`;
  const goalStatus = async (objective, status) => waitFor('goal card ' + status, `const c = ${goalCard(objective)}; return !!c && [...c.querySelectorAll('span')].some(s => s.textContent === ${q(status)})`, 180_000);
  const goalButton = async (objective, text) => {
    await js(`const c = ${goalCard(objective)}; [...c.querySelectorAll('button')].find(b => b.textContent === ${q(text)}).click()`);
  };
  const startGoal = async (objective, check, turns) => {
    await js(`const t = document.querySelector('textarea[placeholder*="Claude"], textarea[placeholder*="Codex"]'); [...t.parentElement.querySelectorAll('button')].find(b => b.textContent === 'Goal').click()`);
    for (const [label, control, value] of [['Acceptance checks', 'textarea', check], ['Max turns', 'input', String(turns)]]) {
      await js(`[...document.querySelectorAll('label')].find(l => l.textContent.startsWith(${q(label)})).querySelector('${control}').focus()`);
      await key('a', { ctrl: true }); await type(value);
    }
    await send(objective);
    await goalStatus(objective, 'running');
  };
  const stopGoal = async ws => {
    const g = await invoke('goal_get', { workspaceId: ws.id });
    if (g && !['done', 'failed', 'stopped'].includes(g.status)) await invoke('goal_stop', { id: g.id });
    await stop(ws.id);
  };

  await step('board-view', async () => scenario(async () => {
    const idle = await openWs('E2E board idle');
    const repoId = idle.repoId;
    const item = await invoke('backlog_add', { input: { repoId, text: 'Run node -e "setTimeout(()=>{},10000)"; reply OK.', agent: 'claude', model: 'haiku' } });
    let started;
    const drag = async (id, column) => {
      // Separate evaluations let React commit drag state before dragover/drop reads it.
      await js(`window.__e2eDrag = new DataTransfer(); document.querySelector('[data-board-card="${id}"]').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__e2eDrag }))`);
      await js(`document.querySelector('[data-testid="board-col-${column}"]').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__e2eDrag }))`);
      await js(`document.querySelector('[data-testid="board-col-${column}"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__e2eDrag })); document.querySelector('[data-board-card="${id}"]')?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__e2eDrag })); delete window.__e2eDrag`);
    };
    try {
      await js(`document.activeElement?.blur()`);
      await key('8', { alt: true });
      await waitFor('five board columns', `return ['backlog','running','needs','review','done'].every(c => document.querySelector('[data-testid="board-col-' + c + '"]')) && document.querySelectorAll('[data-testid^="board-col-"]').length === 5`, 10_000);
      await waitFor('column labels', `return ['Backlog','Running','Needs you','Review','Done'].every(t => [...document.querySelectorAll('[data-testid=board] h2')].some(h => h.textContent.startsWith(t)))`, 5000);
      await waitFor('idle without activity is hidden', `return !document.querySelector('[data-board-card="${idle.id}"]') && document.querySelector('[data-testid=board]').innerText.includes('idle not shown')`, 5000);
      await waitFor('queued card', `return !!document.querySelector('[data-testid=board-col-backlog] [data-board-card="${item.id}"]')`, 10_000);
      await drag(item.id, 'running');
      started = await until('backlog workspace starts', async () => {
        const b = (await invoke('backlog_list', { repoId })).find(b => b.id === item.id);
        return b?.workspaceId ? workspace(b.workspaceId) : null;
      }, 60_000, 100);
      if (!started.branch.startsWith('backlog/')) throw new Error('Backlog drag did not create a backlog/ branch');
      await waitFor('running card in Running', `return !!document.querySelector('[data-testid=board-col-running] [data-board-card="${started.id}"]')`, 10_000);
      const beforeForbidden = await workspace(started.id);
      await drag(started.id, 'needs');
      const afterForbidden = await workspace(started.id);
      if (afterForbidden.status !== 'running' || afterForbidden.dismissedSeq !== beforeForbidden.dismissedSeq) throw new Error('Forbidden drag changed running workspace');
      await waitFor('forbidden move leaves card in Running', `return !!document.querySelector('[data-testid=board-col-running] [data-board-card="${started.id}"]') && !document.querySelector('[data-testid=board-col-needs] [data-board-card="${started.id}"]')`, 5000);
      await stop(started.id);
      // A background reply creates real attention without injecting workspace status.
      await invoke('send_message', { id: idle.id, text: 'Reply OK. Do not use tools.' });
      await finished(idle.id);
      await waitFor('finished background workspace in Needs you', `return !!document.querySelector('[data-testid=board-col-needs] [data-board-card="${idle.id}"]')`, 10_000);
    } finally {
      if (started) await stop(started.id);
      await stop(idle.id);
      if ((await invoke('backlog_list', { repoId })).find(b => b.id === item.id)?.status === 'queued') await invoke('backlog_drop', { id: item.id });
      await key('1', { alt: true });
    }
  }));

  await step('bulk-actions', async () => scenario(async () => {
    const a = await openWs('E2E bulk A');
    const b = await openWs('E2E bulk B');
    const bar = '[data-testid=bulk-bar]';
    const pick = async () => {
      for (const w of [a, b]) await js(`document.querySelector('[data-workspace="${w.id}"]').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`);
      await waitFor('two selected', `return document.querySelector('${bar}')?.innerText.includes('2 selected')`, 5000);
    };
    try {
      await js(`document.activeElement?.blur()`); await key('Escape');
      await pick();
      await ensureInbox();
      await click(bar, 'Message all');
      const prompt = 'Reply ORBIT. Do not use tools.';
      await fill('textarea[aria-label="Message all"]', prompt);
      await key('Enter', { ctrl: true });
      for (const w of [a, b]) {
        await finished(w.id);
        if (!(await events(w.id)).some(e => e.type === 'userMessage' && e.text === prompt)) throw new Error('Bulk message missing in ' + w.id);
      }
      // Successful bulk actions clear their picks; select the same two again for Dismiss.
      await pick();
      await click(bar, 'Dismiss');
      await waitFor('both dismissals complete', `const p = document.querySelector('[data-testid=bulk-progress]'); return p?.innerText.includes('Dismiss') && p.innerText.includes('2 of 2 done') && !p.innerText.includes('skipped')`, 10_000);
      await inboxTab('Needs you');
      await waitFor('both dismissed from Needs you', `return !document.querySelector('${inboxRow(a.id)}') && !document.querySelector('${inboxRow(b.id)}')`, 10_000);
      await pick();
      await js(`document.activeElement?.blur()`); await key('Escape');
      await waitFor('Esc clears selection', `return !document.querySelector('${bar}')?.innerText.includes('selected')`, 5000);
    } finally {
      await stop(a.id); await stop(b.id);
      await js(`document.activeElement?.blur()`); await key('Escape');
      if (await js(`return !!document.querySelector('${bar} [data-testid=bulk-progress]')`)) await click(bar, 'Close');
    }
  }));

  await step('goal-ui', async () => scenario(async () => {
    const ws = await openWs('E2E goal UI');
    try {
      const objective = 'Create done.txt containing ok';
      await startGoal(objective, `node -e "process.exit(require('fs').readFileSync('done.txt','utf8').trim()==='ok'?0:1)"`, 3);
      await goalStatus(objective, 'done');
      await finished(ws.id);
      if (fs.readFileSync(path.join(ws.path, 'done.txt'), 'utf8').trim() !== 'ok') throw new Error('Goal file missing');
      const impossible = 'Reply READY. Do not use tools.';
      await startGoal(impossible, 'node -e "process.exit(1)"', 1);
      await goalStatus(impossible, 'budget');
      await finished(ws.id, 2);
      if (!(await js(`return [...(${goalCard(impossible)}).querySelectorAll('button')].some(b => b.textContent === '+5 turns')`))) throw new Error('Missing +5 turns action');
      await goalButton(impossible, 'Stop');
      await goalStatus(impossible, 'stopped');
    } finally { await stopGoal(ws); }
  }), { failFast: false }); // expects a budget goal

  await step('goal-ui-pause-resume', async () => scenario(async () => {
    const ws = await openWs('E2E goal pause');
    const objective = 'Run node -e "setTimeout(()=>{},8000)"; reply OK.';
    try {
      await startGoal(objective, 'node -e "process.exit(1)"', 2);
      await goalButton(objective, 'Pause');
      await goalStatus(objective, 'paused');
      await finished(ws.id);
      const count = (await events(ws.id)).filter(e => e.type === 'userMessage').length;
      await sleep(2500);
      if ((await events(ws.id)).filter(e => e.type === 'userMessage').length !== count || (await invoke('goal_get', { workspaceId: ws.id })).status !== 'paused') throw new Error('Paused goal sent follow-up');
      await goalButton(objective, 'Resume');
      await goalStatus(objective, 'running');
      await until('resume sends one follow-up', async () => (await events(ws.id)).filter(e => e.type === 'userMessage').length === count + 1, 10_000, 100);
      await goalButton(objective, 'Stop');
      await goalStatus(objective, 'stopped');
    } finally { await stopGoal(ws); }
  }), { failFast: false }); // always-failing check with a small turn budget

  await step('orchestrator-ui', async () => scenario(async () => {
    // Task overrides accept default/local only; default routes through suggestionModel=haiku above.
    await configured({ modelOrchestratePlan: 'default', orchestratorAgents: 'claude', orchestratorClaudeModel: 'haiku', orchestratorCrossReview: false, orchestratorPartTurns: 1, orchestratorLimitShare: 100, saveCommits: true, commitMessages: 'prompt' }, async () => {
      const known = new Set((await invoke('orchestrations_list')).map(o => o.id));
      let orchestration;
      try {
        await leaveCode(); await key('n', { ctrl: true });
        await fill('textarea[placeholder^="Describe the task"]', 'Create x.txt containing X and y.txt containing Y as two separate parts');
        await js(`const l = [...document.querySelectorAll('[data-testid=new-workspace] label')].find(l => l.textContent === 'Orchestrate'); if (!l.querySelector('input').checked) l.querySelector('input').click()`);
        await click('[data-testid=new-workspace]', 'Plan orchestration');
        orchestration = await until('new proposed plan', async () => (await invoke('orchestrations_list')).find(o => !known.has(o.id) && o.status !== 'planning'), 150_000, 250);
        if (orchestration.status !== 'proposed' || orchestration.parts.length !== 2 || orchestration.parts.some(p => p.agent !== 'claude')) throw new Error('Expected two proposed Claude parts: ' + JSON.stringify(orchestration));
        await waitFor('proposed card with agent/model selects', `return document.querySelectorAll('[data-orchestration-card=proposed] select[aria-label^="Agent for part"]').length === 2`, 10_000);
        if (!(await js(`return [...document.querySelectorAll('[data-orchestration-card] button')].filter(b => b.textContent === 'Remove').length === 2`))) throw new Error('Part remove controls missing');
        // Exercise a real model change without running a costly model, then return to Haiku before Start.
        for (const model of ['sonnet', 'haiku']) {
          await select('select[aria-label="Model for part 1"]', model);
          await until('part model persisted', async () => (await invoke('orchestration_get', { id: orchestration.id })).parts[0].model === model, 10_000, 100);
        }
        await select('select[aria-label="Model for part 2"]', 'haiku');
        await until('both parts pinned to Haiku without removal', async () => {
          const o = await invoke('orchestration_get', { id: orchestration.id });
          return o.parts.length === 2 && o.parts.every(p => p.agent === 'claude' && p.model === 'haiku');
        }, 10_000, 100);
        await click('[data-orchestration-card]', 'Start');
        const nested = new Set();
        const done = await until('orchestration done', async () => {
          const o = await invoke('orchestration_get', { id: orchestration.id });
          // Merged part workspaces are archived, so observe nesting while each part is live.
          const ids = await js(`const lead = document.querySelector('[data-workspace="${o.leadWorkspaceId}"]')?.closest('li'); const group = lead?.parentElement.closest('li'); return ${q(o.parts.map(p => p.workspaceId).filter(Boolean))}.filter(id => !!group?.querySelector('[data-workspace="' + id + '"]'))`);
          for (const id of ids) nested.add(id);
          return o.status === 'done' || o.status === 'failed' ? o : null;
        }, 300_000, 100);
        if (done.status !== 'done') throw new Error('Orchestration failed: ' + JSON.stringify(done));
        if (!done.parts.every(p => nested.has(p.workspaceId))) throw new Error('Did not observe both live parts nested under lead');
        const lead = await workspace(done.leadWorkspaceId);
        for (const [file, word] of [['x.txt', 'X'], ['y.txt', 'Y']]) if (fs.readFileSync(path.join(lead.path, file), 'utf8').trim() !== word) throw new Error('Missing merged ' + file);
        await waitFor('done card', `return !!document.querySelector('[data-orchestration-card=done]')`, 10_000);
      } finally {
        // A failed planning assertion must not leave a runnable plan or part behind.
        const plans = (await invoke('orchestrations_list')).filter(o => !known.has(o.id));
        for (const o of plans) if (!['done', 'cancelled'].includes(o.status)) await invoke('orchestrate_cancel', { id: o.id });
        await key('Escape');
      }
    });
  }));

  await step('code-manual-conflict', async () => scenario(async () => {
    await configured({ editorAutosave: 'off' }, async () => {
      const ws = await openWs('E2E manual conflict');
      const name = 'CONFLICT.txt', file = path.join(ws.path, name);
      fs.writeFileSync(file, 'original\n');
      const banner = `[...document.querySelectorAll('[role=status]')].find(e => e.textContent.includes('Changed on disk'))`;
      try {
        await openCode(ws, name);
        await click('[aria-label="Editor mode"]', 'Manual');
        await fill('.cm-content', 'mine\n');
        await waitFor('unsaved manual edit', `return !!document.querySelector('[role=tablist] [aria-label=Unsaved]')`, 5000);
        fs.writeFileSync(file, 'external disk version\n');
        await waitFor('Changed on disk with three actions', `const b = ${banner}; return !!b && ['Reload','Keep mine','Compare'].every(t => [...b.querySelectorAll('button')].some(x => x.textContent === t))`, 10_000);
        // Keep mine is an explicit overwrite confirmation. Decline it to retain conflict protection.
        await h.autoConfirm(false);
        await js(`[...(${banner}).querySelectorAll('button')].find(b => b.textContent === 'Keep mine').click()`);
        await js(`document.querySelector('.cm-content').focus()`); await key('s', { ctrl: true });
        await sleep(500); // Let the asynchronous write reject before checking the retained conflict UI.
        await waitFor('refused save retains dirty tab and Compare', `return !!document.querySelector('[role=tablist] [aria-label=Unsaved]') && !!(${banner})?.querySelector('button') && [...(${banner}).querySelectorAll('button')].some(b => b.textContent === 'Compare')`, 5000);
        if (fs.readFileSync(file, 'utf8') !== 'external disk version\n') throw new Error('Conflicting save overwrote disk');
        await js(`[...(${banner}).querySelectorAll('button')].find(b => b.textContent === 'Compare').click()`);
        await waitFor('disk comparison shows both versions', `return document.querySelector('.code-diff')?.textContent.includes('external disk version') && document.querySelector('.code-diff')?.textContent.includes('mine')`, 10_000);
        await click('[data-code-view]', 'Back to file');
        await h.autoConfirm(true);
        await js(`[...(${banner}).querySelectorAll('button')].find(b => b.textContent === 'Reload').click()`);
        await waitFor('Reload resolves conflict', `return !(${banner}) && !document.querySelector('[role=tablist] [aria-label=Unsaved]') && document.querySelector('.cm-content')?.textContent.includes('external disk version')`, 10_000);
        // Also prove the accepted Keep mine contract: explicit confirmation permits overwrite.
        await fill('.cm-content', 'confirmed mine\n');
        fs.writeFileSync(file, 'another disk version\n');
        await waitFor('second disk conflict', `return !!(${banner})`, 10_000);
        await js(`[...(${banner}).querySelectorAll('button')].find(b => b.textContent === 'Keep mine').click()`);
        await waitFor('confirmed Keep mine clears banner', `return !(${banner})`, 5000);
        await js(`document.querySelector('.cm-content').focus()`); await key('s', { ctrl: true });
        await until('confirmed overwrite saved', async () => fs.readFileSync(file, 'utf8').trim() === 'confirmed mine', 10_000, 100);
        await waitFor('confirmed overwrite clean', `return !document.querySelector('[role=tablist] [aria-label=Unsaved]')`, 5000);
      } finally { await h.autoConfirm(false); await leaveCode(); }
    });
  }));

  await step('code-diff-vs-base', async () => scenario(async () => {
    const ws = await openWs('E2E base diff');
    // Commit the addition so vs HEAD has no diff, while merge-base must still show it as added.
    const name = 'BASE_DIFF.txt', marker = 'E2E_MERGE_BASE_ADDITION';
    fs.writeFileSync(path.join(ws.path, name), marker + '\n');
    const git = (...args) => execFileSync('git', args, { cwd: ws.path, encoding: 'utf8' }).trim();
    git('add', name); git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-qm', 'base diff fixture');
    try {
      await openCode(ws, name);
      await click('[data-code-view]', 'Diff');
      await waitFor('HEAD diff with no added line', `return document.querySelectorAll('.code-diff .cm-editor').length === 2 && !document.querySelector('.code-diff .cm-changedLine')`, 10_000);
      await click('[aria-label="Compare revision"]', 'vs base');
      await waitFor('base diff adds committed line', `return [...document.querySelectorAll('.code-diff .cm-changedLine')].some(e => e.textContent.includes('${marker}')) && [...document.querySelectorAll('[aria-label="Compare revision"] button')].find(b => b.textContent === 'vs base')?.getAttribute('aria-checked') === 'true'`, 10_000);
      const base = git('merge-base', 'HEAD', ws.baseBranch || 'main');
      if (!git('diff', base, '--', name).includes('+' + marker)) throw new Error('Fixture does not differ from merge base');
    } finally { await leaveCode(); }
  }));

  await step('code-settings-editor', async () => scenario(async () => {
    const before = await invoke('get_settings');
    const ws = await openWs('E2E editor settings');
    const name = 'EDITOR_SETTINGS.txt'; fs.writeFileSync(path.join(ws.path, name), 'editor settings fixture\n');
    const size = before.editorFontSize === 18 ? 19 : 18;
    const wrap = !before.editorWordWrap;
    try {
      await openCode(ws, name);
      await openSettingsView();
      await js(`document.querySelector('[data-settings-nav=editor]').click()`);
      await select('select[aria-label="Editor font size"]', String(size));
      await js(`document.querySelector('[data-setting=editorWordWrap] [role=switch]').click()`);
      await until('editor settings persisted', async () => { const s = await invoke('get_settings'); return s.editorFontSize === size && s.editorWordWrap === wrap; }, 5000, 100);
      await closeSettingsView(); await openCode(ws, name);
      await waitFor('CodeMirror uses font and wrapping', `const e = document.querySelector('[data-code-view] .cm-editor'); return !!e && getComputedStyle(e).fontSize === '${size}px' && !!e.querySelector('.cm-lineWrapping') === ${wrap}`, 10_000);
    } finally {
      await closeSettingsView();
      await invoke('update_settings', { patch: { editorFontSize: before.editorFontSize, editorWordWrap: before.editorWordWrap } });
      await reloadUi(); await leaveCode();
    }
  }));

  await step('codex-rewind', async () => scenario(async () => {
    await configured({ saveCommits: true, commitMessages: 'prompt' }, async () => {
      // Match the existing Codex steps: null selects the installed CLI's default model.
      const ws = await openWs('E2E Codex rewind', { agent: 'codex', model: E2E_CODEX_MODEL });
      try {
        for (const [i, file, word] of [[1, 'ONE.txt', 'one'], [2, 'TWO.txt', 'two']]) {
          await send(`Write ${file} containing ${word}; do not commit; reply done.`);
          await finished(ws.id, i);
        }
        await until('two rewind checkpoints', async () => (await invoke('workspace_turn_points', { workspaceId: ws.id })).length === 2, 30_000, 100);
        if (!fs.existsSync(path.join(ws.path, 'ONE.txt')) || !fs.existsSync(path.join(ws.path, 'TWO.txt'))) throw new Error('Rewind fixture files missing');
        await waitFor('hover rewind action', `return !!document.querySelector('[data-rewind-here]:not(:disabled)')`, 10_000);
        await h.autoConfirm(true);
        // The action beside user message 2 rewinds to the end of turn 1.
        const rect = await js(`const b = document.querySelector('[data-rewind-here]'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }`);
        await h.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...rect });
        await waitFor('hover action visible', `const b = document.querySelector('[data-rewind-here]'); return getComputedStyle(b.parentElement).opacity === '1'`, 5000);
        await h.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...rect });
        await h.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...rect });
        await until('second file and turn removed', async () => !fs.existsSync(path.join(ws.path, 'TWO.txt')) && (await events(ws.id)).filter(e => e.type === 'turnCompleted').length === 1, 30_000, 200);
        if (!fs.existsSync(path.join(ws.path, 'ONE.txt'))) throw new Error('Rewind removed first file');
        await waitFor('transcript ends after first turn', `return document.querySelectorAll('[data-user-message]').length === 1 && !document.body.innerText.includes('Write TWO.txt') && !!document.querySelector('[data-rewind-divider]')`, 10_000);
      } finally { await stop(ws.id); await h.autoConfirm(false); }
    });
  }));

  await step('codex-mcp', async () => scenario(async () => {
    const script = path.join(scratch, 'echo-word.cjs');
    fs.writeFileSync(script, [
      "const rl = require('readline').createInterface({input:process.stdin});",
      "const send = (id,result) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');",
      "rl.on('line',line=>{let r;try{r=JSON.parse(line)}catch{return}if(r.id===undefined)return;",
      "if(r.method==='initialize')send(r.id,{protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'echo-word',version:'1'}});",
      "else if(r.method==='tools/list')send(r.id,{tools:[{name:'echo_word',description:'Echo the word argument',inputSchema:{type:'object',properties:{word:{type:'string'}},required:['word']}}]});",
      "else if(r.method==='tools/call')send(r.id,{content:[{type:'text',text:r.params.arguments.word}]});else send(r.id,{});});",
    ].join('\n'));
    const server = await invoke('save_mcp_server', { server: { id: '', name: 'e2eecho', transport: 'stdio', command: process.execPath, args: [script], env: {}, url: null, headers: {}, enabled: true } });
    let ws;
    try {
      const probe = await invoke('test_mcp_server', { server });
      if (probe.name !== 'echo-word') throw new Error('MCP probe failed');
      ws = await openWs('E2E Codex MCP', { agent: 'codex', model: E2E_CODEX_MODEL });
      await invoke('set_workspace_mcp_servers', { id: ws.id, disabled: (await invoke('list_mcp_servers')).filter(s => s.id !== server.id).map(s => s.id) });
      await send('Call echo_word with word PING; reply only with the tool result.');
      await finished(ws.id);
      const evs = await events(ws.id);
      if (!evs.some(e => e.type === 'toolCall' && /echo_word/.test(e.name)) || !evs.some(e => e.type === 'toolResult' && !e.isError && /PING/.test(e.output))) throw new Error('Codex did not successfully call echo_word');
      await waitFor('PING reply', `return [...document.querySelectorAll('.prose-chat')].some(e => e.innerText.includes('PING'))`, 10_000);
      // Existing mcp-servers covers Claude's real orbit_ping call and result reply.
    } finally { if (ws) await stop(ws.id); await invoke('delete_mcp_server', { id: server.id }); fs.rmSync(script, { force: true }); }
  }));

  await step('codex-image-view', async () => scenario(async () => {
    const ws = await openWs('E2E Codex image view', { agent: 'codex', model: E2E_CODEX_MODEL });
    fs.writeFileSync(path.join(ws.path, 'red.png'), solidPng([255, 0, 0], 8));
    try {
      await send('Use view_image on red.png and say its main colour in one word.');
      await finished(ws.id);
      const evs = await events(ws.id);
      if (!evs.some(e => e.type === 'toolCall' && e.name === 'ViewImage')) {
        console.log('      skipped: Codex model did not emit imageView; successful turn completion asserted');
        return;
      }
      if (!evs.some(e => e.type === 'toolResult' && e.images?.length)) throw new Error('imageView emitted without an image result');
      await waitFor('image block in transcript', `return !!document.querySelector('[data-chat-image] img') && !document.querySelector('[data-user-message] [data-chat-image]')`, 10_000);
      if (!/red/i.test(await ui.lastMessage())) throw new Error('Image answer did not identify red');
    } finally { await stop(ws.id); }
  }));

  await step('codex-teammate-memory', async () => scenario(async () => {
    const t = await invoke('save_teammate', { input: { name: 'E2E Codex Notes', avatar: '', description: 'Keeps personal notes.', agent: 'codex', model: E2E_CODEX_MODEL, profile: null, repos: [], readonly: false, instructions: 'Only edit your own notes file. Answer in one word.' } });
    let id;
    try {
      const sent = await invoke('teammate_send', { slug: t.slug, text: 'Append the word ORBIT-NOTE to your notes file, then reply done', repoId: null, newTask: null });
      id = sent.workspaceId;
      await finished(id);
      const file = path.join(h.home, 'teammates', t.slug + '.memory.md');
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('ORBIT-NOTE')) console.log('      Codex teammate memory: ORBIT-NOTE persisted');
      else {
        const summary = await invoke('workspace_summary', { id });
        if (!/sandbox|permission|denied|read.only|outside.*(workspace|writable)|not.*writ/i.test(summary.lastAssistantText || '')) throw new Error('No memory append or reported sandbox refusal: ' + summary.lastAssistantText);
        console.log('      Codex teammate memory: agent reported sandbox refusal');
      }
    } finally { if (id) await stop(id); await invoke('delete_teammate', { slug: t.slug }); }
  }));

  await step('inbox-snooze-menu', async () => scenario(async () => {
    const ws = await openWs('E2E snooze menu');
    const selector = inboxRow(ws.id);
    try {
      await inboxTab('Needs you');
      await invoke('send_message', { id: ws.id, text: 'Reply OK. Do not use tools.' });
      await finished(ws.id);
      await waitFor('attention row', `return !!document.querySelector('${selector}')`, 10_000);
      await js(`document.querySelector('${selector}').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
      await waitFor('focused row snooze action', `return [...document.querySelectorAll('${selector} button')].some(b => b.textContent.startsWith('Snooze'))`, 5000);
      await js(`[...document.querySelectorAll('${selector} button')].find(b => b.textContent.startsWith('Snooze')).click()`);
      const tomorrow = await js(`return [...document.querySelectorAll('${selector} button')].find(b => b.textContent === 'Until tomorrow 9:00')?.textContent`);
      if (!tomorrow) throw new Error('Tomorrow 9:00 menu option missing');
      await click(selector, tomorrow);
      await waitFor('snoozed row leaves Needs you', `return !document.querySelector('${selector}')`, 10_000);
      const untilTs = (await workspace(ws.id)).snoozedUntil;
      const expected = new Date(); expected.setDate(expected.getDate() + 1); expected.setHours(9, 0, 0, 0);
      if (Math.abs(untilTs - expected.getTime()) > 60_000) throw new Error('Snooze did not persist tomorrow at 9');
      await inboxTab('All');
      await waitFor('All snoozed marker', `return document.querySelector('${selector}')?.innerText.includes('Snoozed until')`, 10_000);
      await invoke('snooze_workspace', { id: ws.id, until: 0 });
      await waitFor('snoozed marker removed', `return !!document.querySelector('${selector}') && !document.querySelector('${selector}').innerText.includes('Snoozed until')`, 10_000);
      await inboxTab('Needs you');
      await waitFor('unsnoozed row returns', `return !!document.querySelector('${selector}')`, 10_000);
    } finally { await invoke('snooze_workspace', { id: ws.id, until: 0 }); await stop(ws.id); }
  }));
}
