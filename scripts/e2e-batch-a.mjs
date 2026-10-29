// Batch A scenarios share the main suite's driver and helpers. No app work occurs on import.
import fs from 'node:fs';
import path from 'node:path';

export async function batchA({ h, ui, mkWs, selectWsInSidebar, withSettings, openSettingsView, closeSettingsView, ensureInbox, ensureTeammates, reloadUi, throwaway, repo }) {
  const { step, invoke, js, waitFor, until, key, type, home } = h;
  const q = JSON.stringify;
  const row = id => `document.querySelector('[data-workspace="${id}"]')`;
  const inboxRow = id => `document.querySelector('[data-inbox-workspace="${id}"]')`;
  const cheap = { aiSuggestions: false, suggestionModel: 'haiku', memorySuggest: 'off', pairDefault: false, turnChecks: 'off', defaultProfile: '' };
  const events = async id => (await invoke('load_events', { id })).map(e => e.event);
  const finished = id => until('successful turn completed', async () => {
    const end = (await events(id)).find(e => e.type === 'turnCompleted');
    if (end?.isError) throw new Error(end.error || 'Agent turn failed');
    return end && !end.isError;
  }, 120_000, 400);
  const tab = async label => {
    await ensureInbox();
    await js(`[...document.querySelectorAll('header button')].find(b => b.innerText.trim() === ${q(label)}).click()`);
  };
  const fill = async (selector, value) => {
    await waitFor('field ready', `return !!document.querySelector(${q(selector)})`, 10_000);
    await js(`document.querySelector(${q(selector)}).focus()`);
    await key('a', { ctrl: true });
    await type(value);
  };
  const openMemory = async repoId => {
    if (!(await js(`return !!document.querySelector('[data-memory]')`))) await js(`document.querySelector('[data-nav="Memory"]').click()`);
    await waitFor('Memory view', `return !!document.querySelector('[data-memory]')`, 10_000);
    await js(`document.querySelector('[data-memory-scope="${repoId}"]').click()`);
    // Scope heading and loaded textarea must both belong to the requested repo.
    const expected = await invoke('memory_get', { scope: 'repo', repoId });
    const repoName = (await invoke('list_repos')).find(r => r.id === repoId).name;
    await waitFor('repo notes loaded', `return document.querySelector('[data-memory] h2')?.innerText === ${q(repoName)} && document.querySelector('textarea[aria-label="Memory notes"]')?.value === ${q(expected)}`, 10_000);
  };

  await step('create-without-task', async () => {
    await withSettings(cheap, async () => {
      const ws = await ui.newWorkspace({ prompt: '', name: 'E2E idle workspace', model: 'haiku' });
      if (ws.status !== 'idle' || !ws.branch || !fs.existsSync(path.join(ws.path, '.git'))) throw new Error('Idle workspace has no worktree or branch');
      const { execFileSync } = await import('node:child_process');
      if (execFileSync('git', ['branch', '--show-current'], { cwd: ws.path, encoding: 'utf8' }).trim() !== ws.branch) throw new Error('Worktree branch differs from db');
      await waitFor('empty focused composer', `const t = document.querySelector('textarea[placeholder*="Claude"]'); return !!t && document.activeElement === t && t.value === '' && !document.querySelector('[data-user-message]')`, 10_000);
      if ((await events(ws.id)).some(e => e.type === 'userMessage')) throw new Error('Empty prompt sent a user message');
    });
  });

  await step('rename-and-context-menu', async () => {
    const ws = await mkWs('E2E rename source');
    await waitFor('workspace row', `return !!${row(ws.id)}`, 10_000);
    await selectWsInSidebar(ws.name);
    const menu = async () => {
      await js(`const r = ${row(ws.id)}; const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.x + 20, clientY: b.y + 10 }))`);
      await waitFor('workspace context menu', `return !!document.querySelector('[role=menu]')`, 5000);
    };
    await menu();
    await js(`[...document.querySelectorAll('[role=menuitem]')].find(b => b.innerText === 'Rename').click()`);
    const renamed = 'E2E renamed workspace';
    await fill('input[aria-label="Workspace name"]', renamed);
    await key('Enter');
    await until('db rename persisted', async () => (await invoke('list_workspaces')).find(w => w.id === ws.id)?.name === renamed, 10_000, 200);
    await waitFor('sidebar and header renamed', `return ${row(ws.id)}?.innerText.includes(${q(renamed)}) && document.querySelector('header h1')?.innerText === ${q(renamed)}`, 10_000);
    await menu();
    try {
      if (!(await js(`const labels = [...document.querySelectorAll('[role=menuitem]')].map(b => b.innerText); return labels.includes('Reveal in Explorer') && labels.some(t => t.startsWith('Archive'))`))) throw new Error('Workspace menu entries missing');
    } finally { await key('Escape'); }
  });

  await step('unread-marker', async () => {
    await withSettings(cheap, async () => {
      const background = await mkWs('E2E unread background');
      const foreground = await mkWs('E2E unread foreground');
      await waitFor('foreground row', `return !!${row(foreground.id)}`, 10_000);
      await selectWsInSidebar(foreground.name);
      await invoke('send_message', { id: background.id, text: 'Reply OK. Do not use tools.' });
      await finished(background.id);
      await waitFor('background unread marker', `return !!${row(background.id)}?.querySelector('[data-unread]') && document.querySelector('header h1')?.innerText === ${q(foreground.name)}`, 10_000);
      await selectWsInSidebar(background.name);
      await waitFor('unread marker clears', `return !!${row(background.id)} && !${row(background.id)}.querySelector('[data-unread]')`, 10_000);
    });
  });

  await step('inbox-all-tab-and-focus', async () => {
    await withSettings(cheap, async () => {
      const a = await mkWs('E2E inbox first');
      const b = await mkWs('E2E inbox second');
      // Two one-word turns provide real attention rows without a test-only activity injector.
      await invoke('send_message', { id: a.id, text: 'Reply OK. Do not use tools.' });
      await finished(a.id);
      await invoke('send_message', { id: b.id, text: 'Reply OK. Do not use tools.' });
      await finished(b.id);
      await tab('All');
      const live = await invoke('list_workspaces');
      await waitFor('every live workspace has a status in All', `return ${q(live.map(w => ({ id: w.id, status: w.status })))}.every(w => { const r = document.querySelector('[data-inbox-workspace="' + w.id + '"]'); return r && r.querySelector('[data-status]')?.dataset.status === w.status; })`, 15_000);
      await tab('Needs you');
      await waitFor('two new attention rows', `return !!${inboxRow(a.id)} && !!${inboxRow(b.id)}`, 15_000);
      // Temporarily snooze older rows so these are the first two workspace rows.
      const others = live.filter(w => ![a.id, b.id].includes(w.id));
      try {
        for (const w of others) await invoke('snooze_workspace', { id: w.id, until: Date.now() + 3_600_000 });
        await waitFor('two attention rows only', `return document.querySelectorAll('[data-inbox-workspace]').length === 2`, 10_000);
        const ids = await js(`return [...document.querySelectorAll('[data-inbox-workspace]')].map(r => r.dataset.inboxWorkspace)`);
        await js(`${inboxRow(ids[0])}.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); document.activeElement?.blur()`);
        await waitFor('first row focused', `return ${inboxRow(ids[0])}?.dataset.focused === 'true'`, 5000);
        await key('e');
        await waitFor('next row keeps index zero focus', `return !${inboxRow(ids[0])} && document.querySelector('[data-inbox-workspace]')?.dataset.inboxWorkspace === ${q(ids[1])} && ${inboxRow(ids[1])}?.dataset.focused === 'true'`, 10_000);
      } finally {
        for (const w of others) await invoke('snooze_workspace', { id: w.id, until: w.snoozedUntil ?? 0 });
      }
    });
  });

  await step('build-this-plan-chip', async () => {
    await withSettings(cheap, async () => {
      const ws = await ui.newWorkspace({ name: 'E2E planner chip', prompt: '', model: 'haiku', profile: 'shipkit:planner' });
      try {
        // Finish in the background: a foreground reply is marked seen and leaves Needs you.
        await tab('Needs you');
        await invoke('send_message', { id: ws.id, text: 'Plan only: one step to say OK; do not implement or use tools. Reply with one sentence.' });
        await finished(ws.id);
        await waitFor('planner attention row', `return !!${inboxRow(ws.id)}`, 10_000);
        await js(`${inboxRow(ws.id)}.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
        await waitFor('Build this plan chip', `return [...(${inboxRow(ws.id)}?.querySelectorAll('button') ?? [])].some(b => b.innerText.includes('Build this plan'))`, 10_000);
        await js(`[...${inboxRow(ws.id)}.querySelectorAll('button')].find(b => b.innerText.includes('Build this plan')).click()`);
        await until('builder handoff stored and turn starts', async () => {
          const updated = (await invoke('list_workspaces')).find(w => w.id === ws.id);
          const sent = (await events(ws.id)).some(e => e.type === 'userMessage' && e.text === 'Implement the plan above.');
          return updated?.profile === 'shipkit:builder' && sent && updated.status === 'running';
        }, 15_000, 100);
      } finally {
        await invoke('interrupt', { id: ws.id });
        await until('builder turn stopped', async () => (await invoke('list_workspaces')).find(w => w.id === ws.id)?.status !== 'running', 30_000, 200);
      }
    });
  });

  await step('settings-pages', async () => {
    const before = await invoke('get_settings');
    const errorsBefore = h.consoleErrors().length;
    // Reversible switches only; the MCP endpoint binds loopback and is restored immediately.
    const toggles = { general: 'notifications', editor: 'editorWordWrap', agents: 'orchestratorFallback', git: 'simplifyLowRiskButton', integrations: 'linearReportBack', review: 'reviewWrapLines', mcp: 'mcpServer', inbox: 'aiSuggestions', models: 'localAgents', voice: 'voiceAutoSend', mobile: 'remotePush' };
    const changed = {};
    try {
      await openSettingsView();
      const sections = await js(`return [...document.querySelectorAll('[data-settings-nav]')].map(b => ({ id: b.dataset.settingsNav, title: b.innerText }))`);
      if (!sections.length) throw new Error('Settings nav is empty');
      for (const { id, title } of sections) {
        await js(`document.querySelector('[data-settings-nav="${id}"]').click()`);
        await waitFor(`${title} visible heading`, `const h = document.querySelector('#settings-${id} h2'); const r = h?.getBoundingClientRect(); return h?.innerText === ${q(title)} && r.height > 0 && r.top >= 0 && r.top < innerHeight`, 5000);
        const field = toggles[id];
        if (!field) {
          const switches = await js(`return document.querySelectorAll('#settings-${id} [role=switch]:not(:disabled)').length`);
          if (switches) console.log('      skipped: ' + id + ' has only service/configuration switches; no harmless toggle');
          continue;
        }
        const selector = `[data-setting="${field}"]`;
        changed[field] = before[field];
        await js(`document.querySelector(${q(selector + ' [role=switch]')}).click()`);
        await waitFor(`${id} Saved`, `return document.querySelector(${q(selector + ' [role=status]')})?.getAttribute('aria-hidden') === 'false'`, 5000);
        await until(`${field} persisted`, async () => (await invoke('get_settings'))[field] === !before[field], 5000, 100);
        await js(`document.querySelector(${q(selector + ' [role=switch]')}).click()`);
        await until(`${field} restored`, async () => (await invoke('get_settings'))[field] === before[field], 5000, 100);
      }
      const errors = h.consoleErrors().slice(errorsBefore);
      if (errors.length) throw new Error(`Settings console error: ${errors[0]}`);
    } finally {
      await invoke('update_settings', { patch: changed });
      await closeSettingsView();
      await reloadUi();
    }
  });

  await step('teammate-avatar-picker', async () => {
    const t = await throwaway('E2E Avatar');
    try {
      await ensureTeammates();
      const selector = `[data-teammates] [data-teammate="${t.slug}"]`;
      await waitFor('custom teammate', `return !!document.querySelector(${q(selector)})`, 10_000);
      await js(`document.querySelector(${q(selector)}).click()`);
      await waitFor('teammate thread', `return !!document.querySelector('[data-teammate-thread="${t.slug}"]')`, 5000);
      await js(`[...document.querySelectorAll('[data-teammate-thread="${t.slug}"] header button')].find(b => b.innerText.trim() === 'Edit').click()`);
      await waitFor('avatar picker', `return !!document.querySelector('[data-avatar-picker]')`, 5000);
      await js(`[...document.querySelectorAll('[data-avatar-picker] button')].find(b => b.innerText.trim() === 'Shuffle').click()`);
      await js(`[...document.querySelectorAll('[data-teammate-editor] button')].find(b => b.innerText.trim() === 'Save').click()`);
      const saved = await until('new avatar persisted', async () => {
        const v = (await invoke('list_teammates')).find(x => x.slug === t.slug);
        return v?.avatar && v.avatar !== t.avatar ? v : null;
      }, 10_000, 200);
      await waitFor('sidebar avatar re-rendered', `return document.querySelector(${q(selector + ' [data-avatar]')})?.getAttribute('data-avatar') === ${q(saved.avatar)}`, 10_000);
    } finally { await key('Escape'); await invoke('delete_teammate', { slug: t.slug }); }
  });

  await step('start-page', async () => {
    // Removing the persisted selection and reloading uses the ordinary boot path, with no test hook.
    const selected = await js(`return localStorage.getItem('selectedWorkspace')`);
    try {
      await js(`localStorage.removeItem('selectedWorkspace')`);
      await reloadUi();
      await waitFor('OrbitHero on start page', `return !!document.querySelector('main [data-orbit-hero]')`, 10_000);
      await js(`[...document.querySelectorAll('main button')].find(b => b.innerText.includes('New workspace')).click()`);
      await waitFor('New workspace dialog', `return !!document.querySelector('[data-testid=new-workspace]')`, 5000);
    } finally {
      await key('Escape');
      await js(`if (${q(selected)} !== null) localStorage.setItem('selectedWorkspace', ${q(selected)});`);
      await reloadUi();
    }
  });

  await step('memory-view', async () => {
    const repoId = (await invoke('list_repos')).find(r => path.resolve(r.path) === path.resolve(repo)).id;
    const before = await invoke('memory_get', { scope: 'repo', repoId });
    const file = path.join(home, 'memory', 'repos', `${repoId}.md`);
    let proposal;
    try {
      await openMemory(repoId);
      await fill('textarea[aria-label="Memory notes"]', '- E2E repo note.\n');
      await key('s', { ctrl: true });
      await until('repo note saved on disk', async () => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === '- E2E repo note.\n', 10_000, 200);
      const count = (await invoke('memory_proposals', {})).length;
      proposal = await invoke('memory_test_propose', { repoId, text: 'Original E2E proposal.' });
      const selector = `[data-memory-proposal="${proposal}"]`;
      await waitFor('pending proposal and badge', `return !!document.querySelector(${q(selector)}) && document.querySelector('[data-nav="Memory"] [data-nav-count]')?.textContent === '${count + 1}'`, 10_000);
      await js(`[...document.querySelector(${q(selector)}).querySelectorAll('button')].find(b => b.innerText === 'Edit').click()`);
      await fill('input[aria-label="Edit suggestion"]', 'Edited E2E proposal.');
      await key('Enter');
      await until('edited note appended', async () => fs.readFileSync(file, 'utf8') === '- E2E repo note.\n- Edited E2E proposal.\n', 10_000, 200);
      await waitFor('proposal removed and badge drops', `return !document.querySelector(${q(selector)}) && Number(document.querySelector('[data-nav="Memory"] [data-nav-count]')?.textContent ?? 0) === ${count}`, 10_000);
      if ((await invoke('memory_proposals', {})).some(p => p.id === proposal)) throw new Error('Approved proposal remains pending');
    } finally {
      if (proposal && (await invoke('memory_proposals', {})).some(p => p.id === proposal)) await invoke('memory_reject', { id: proposal });
      await invoke('memory_set', { scope: 'repo', repoId, text: before });
    }
  });

  await step('memory-in-context', async () => {
    const repoId = (await invoke('list_repos')).find(r => path.resolve(r.path) === path.resolve(repo)).id;
    const before = await invoke('memory_get', { scope: 'repo', repoId });
    try {
      await withSettings({ ...cheap, memoryEnabled: true }, async () => {
        await invoke('memory_set', { scope: 'repo', repoId, text: '- The codeword is ZEPHYR.\n' });
        const ws = await mkWs('E2E memory context', { repoId });
        await waitFor('memory workspace row', `return !!${row(ws.id)}`, 10_000);
        await selectWsInSidebar(ws.name);
        await invoke('send_message', { id: ws.id, text: 'What codeword is in your memory notes? Reply with the word only.' });
        await finished(ws.id);
        const summary = await invoke('workspace_summary', { id: ws.id });
        if (!summary.lastAssistantText?.includes('ZEPHYR')) throw new Error(`Memory codeword missing: ${summary.lastAssistantText}`);
        await waitFor('codeword in transcript', `return [...document.querySelectorAll('.prose-chat')].some(e => e.innerText.includes('ZEPHYR'))`, 10_000);
      });
    } finally { await invoke('memory_set', { scope: 'repo', repoId, text: before }); }
  });

  await step('memory-suggest-auto', async () => {
    const repoId = (await invoke('list_repos')).find(r => path.resolve(r.path) === path.resolve(repo)).id;
    const notes = await invoke('memory_get', { scope: 'repo', repoId });
    const userNotes = await invoke('memory_get', { scope: 'user' });
    try {
      await withSettings({ ...cheap, memoryEnabled: true, memorySuggest: 'auto', modelMemorySuggest: 'haiku' }, async () => {
        const ws = await mkWs('E2E memory auto', { repoId });
        const before = await invoke('test_counters', { workspaceId: ws.id });
        await invoke('send_message', { id: ws.id, text: 'Use three separate tool calls: Read package.json, Read README.md, then Glob * to list files. Reply OK.' });
        await finished(ws.id);
        if ((await events(ws.id)).filter(e => e.type === 'toolCall').length < 3) throw new Error('Source turn did not make three tool calls');
        const counters = await until('memory suggestion call successfully completed (zero entries is valid)', async () => {
          const c = await invoke('test_counters', { workspaceId: ws.id });
          return c.memorySuggestStarted > before.memorySuggestStarted && c.memorySuggestCompleted > before.memorySuggestCompleted ? c : null;
        }, 90_000, 500);
        if ((await invoke('memory_proposals', {})).some(p => p.workspaceId === ws.id)) throw new Error('Auto mode left a pending proposal');
        console.log(`      suggestion pipeline completed; accepted ${counters.memoryAccepted} entries (zero is valid)`);
      });
    } finally {
      await invoke('memory_set', { scope: 'repo', repoId, text: notes });
      await invoke('memory_set', { scope: 'user', text: userNotes });
    }
  });
}
