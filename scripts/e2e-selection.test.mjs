import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectSteps } from './e2e-selection.mjs';
import { appSteps } from './e2e-steps.mjs';
import { githubSteps } from './e2e-github-steps.mjs';

test('group union includes transitive dependencies and cheap prerequisites', () => {
  const catalog = {
    boot: { tags: ['harness'], needs: [], always: true },
    source: { tags: ['agent'], needs: [] },
    intermediate: { tags: ['ship'], needs: ['source'] },
    review: { tags: ['review'], needs: ['intermediate'] },
    other: { tags: ['memory'], needs: [] },
  };
  assert.deepEqual([...selectSteps(catalog, ['--group', 'review,memory']).selected].sort(), Object.keys(catalog).sort());
});

test('single step keeps legacy prerequisites-only behavior, paths and --from work', () => {
  const single = selectSteps(appSteps, ['worktree-on-disk']);
  assert.deepEqual([...single.selected].sort(), ['add-repo', 'boots-real-backend', 'worktree-on-disk']);
  assert.equal(selectSteps(appSteps, ['C:\\temp\\orbit', 'settings-pages']).scratchArg, 'C:\\temp\\orbit');
  const resume = selectSteps(appSteps, ['--from', 'memory-view']);
  const names = Object.keys(appSteps);
  assert.deepEqual([...resume.selected], [...names.slice(names.indexOf('memory-view')), 'boots-real-backend', 'add-repo']);
  const github = selectSteps(githubSteps, ['--group', 'intake']);
  assert.ok(github.selected.has('fix-ci-from-inbox'));
});

test('invalid selectors fail before launch', () => {
  for (const args of [['--group', 'typo'], ['--from', 'typo'], ['typo'], ['--group'], ['--from'], ['--wat'], ['settings-pages', '--group', 'memory']]) {
    assert.throws(() => selectSteps(appSteps, args));
  }
});

test('list and help exit before resolving scratch or touching an app', () => {
  const originalExit = process.exit;
  const originalLog = console.log;
  const lines = [];
  try {
    process.exit = code => { assert.equal(code, 0); throw new Error('listed'); };
    console.log = line => lines.push(line);
    assert.throws(() => selectSteps(githubSteps, ['--list']), /listed/);
    assert.equal(lines.length, Object.keys(githubSteps).length);
    assert.ok(lines.some(line => line.includes('write-ticket') && line.includes('fix-ci-from-inbox')));
    assert.throws(() => selectSteps(appSteps, ['--help']), /listed/);
  } finally { process.exit = originalExit; console.log = originalLog; }
});

test('catalog order and coverage match every registered scenario', () => {
  for (const [catalog, files] of [[appSteps, ['e2e.mjs', 'e2e-batch-a.mjs', 'e2e-batch-b.mjs', 'e2e-batch-c.mjs', 'e2e-batch-d.mjs']], [githubSteps, ['e2e-github.mjs']]]) {
    const names = files.flatMap(file => [...fs.readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/await (?:h\.)?step\(['"]([^'"]+)['"]/g)].map(m => m[1]));
    if (catalog === appSteps) names.splice(names.indexOf('attachments-file'), 0, 'attachments-image', 'attachments-codex-image');
    assert.deepEqual(Object.keys(catalog), names);
    assert.equal(selectSteps(catalog, []).selected.size, names.length);
  }
});
