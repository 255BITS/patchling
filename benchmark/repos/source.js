import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix } from 'node:path';

export const defaultCache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'patchling-benchmark-repos');

/** Git gets no user configuration, credentials or prompts. The repositories are bare, so no hook or filter runs. */
function git(directory, args, input) {
  const result = spawnSync('git', ['--git-dir', directory, ...args], {
    input, maxBuffer: 256 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: '/nonexistent', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.toString().trim()}`);
  return result.stdout;
}

const directoryOf = (task, cache) => join(cache, task.repository.replace('/', '__') + '.git');

/** Download the two pinned commits. A commit ID covers its content, so a changed source cannot pass. */
export function fetchSource(task, cache = defaultCache) {
  const directory = directoryOf(task, cache);
  mkdirSync(cache, { recursive: true });
  if (!existsSync(directory)) git(directory, ['init', '--quiet', '--bare']);
  try {
    git(directory, ['cat-file', '-e', task.reference + '^{tree}']);
    git(directory, ['cat-file', '-e', task.base + '^{tree}']);
  } catch {
    git(directory, ['fetch', '--quiet', '--no-tags', '--depth', '2', `https://github.com/${task.repository}`, `+${task.reference}:refs/pinned/${task.reference}`]);
  }
  const parent = git(directory, ['rev-parse', task.reference + '^']).toString().trim();
  if (parent !== task.base) throw new Error(`${task.id}: ${task.base} is not the parent of ${task.reference}`);
}

/** Regular files. A link to one of them becomes a copy. Any other link is left out, as it could lead outside the project. */
function readTree(directory, commit) {
  const entries = git(directory, ['ls-tree', '-r', '-z', '--full-tree', commit]).toString().split('\0').filter(Boolean)
    .map(line => /^(\d+) (\w+) (\w+)\t(.*)$/s.exec(line)).filter(match => match[2] === 'blob');
  const packed = git(directory, ['cat-file', '--batch'], entries.map(match => match[3] + '\n').join(''));
  const files = new Map();
  const links = [];
  let at = 0;
  for (const [, mode, , , path] of entries) {
    const end = packed.indexOf(10, at);
    const size = Number(packed.subarray(at, end).toString().split(' ')[2]);
    const content = packed.subarray(end + 1, end + 1 + size);
    if (mode === '120000') links.push([path, posix.join(posix.dirname(path), content.toString())]);
    else files.set(path, { content, executable: mode === '100755' });
    at = end + 1 + size + 1;
  }
  for (const [path, target] of links) if (files.has(target)) files.set(path, files.get(target));
  return files;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Everything a trial needs, held in memory.
 * `before` is the project at the base commit with the test files of the reference commit.
 * @returns {{ before: Map<string, { content: Buffer, executable: boolean }>, visible: Record<string, string>,
 *   after: Record<string, string>, patch: string, changed: string[] }}
 */
export function loadSource(task, cache = defaultCache) {
  const directory = directoryOf(task, cache);
  if (!existsSync(directory)) throw new Error(`${task.id}: no source. Run: node benchmark/repos/run.js prepare`);
  const before = readTree(directory, task.base);
  const reference = readTree(directory, task.reference);
  const text = (tree, path) => {
    if (!tree.has(path)) throw new Error(`${task.id}: no file ${path}`);
    return utf8.decode(tree.get(path).content);
  };
  const visible = Object.fromEntries(task.visible.map(path => [path, text(before, path)]));
  const after = Object.fromEntries(task.visible.map(path => [path, text(reference, path)]));
  for (const path of task.tests) before.set(path, reference.get(path));
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
  return {
    before, visible, after,
    patch: git(directory, [...diff, task.base, task.reference, '--', ...task.visible]).toString(),
    changed: git(directory, [...diff, '--name-only', '-z', task.base, task.reference]).toString().split('\0').filter(Boolean),
  };
}
