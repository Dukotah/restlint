import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '../bin/restlint.mjs');

// Run the CLI with stdin input; return { stdout, status }.
function run(args, input) {
  try {
    const stdout = execFileSync('node', [CLI, ...args], {
      input: input ?? '',
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' }
    });
    return { stdout, status: 0 };
  } catch (e) {
    return { stdout: e.stdout || '', stderr: e.stderr || '', status: e.status };
  }
}

test('cli: --help exits 0 and prints usage', () => {
  const { stdout, status } = run(['--help'], '');
  assert.equal(status, 0);
  assert.ok(/Usage:/.test(stdout));
});

test('cli: --version prints a version', () => {
  const { stdout, status } = run(['--version'], '');
  assert.equal(status, 0);
  assert.ok(/\d+\.\d+\.\d+/.test(stdout));
});

test('cli: clean API exits 0', () => {
  const { status, stdout } = run([], 'GET /users\nGET /users/{id}');
  assert.equal(status, 0);
  assert.ok(/No violations/.test(stdout));
});

test('cli: error-severity violation exits 1', () => {
  const { status } = run([], 'GET /getUsers');
  assert.equal(status, 1);
});

test('cli: warning-only input exits 0 (only errors fail CI)', () => {
  // uppercase segment is a warning, not an error
  const { status } = run([], 'GET /USERS');
  assert.equal(status, 0);
});

test('cli: --format json emits valid JSON with score', () => {
  const { stdout } = run(['--format', 'json'], 'GET /getUsers');
  const parsed = JSON.parse(stdout);
  assert.ok(typeof parsed.score === 'number');
  assert.ok(Array.isArray(parsed.violations));
});

test('cli: --format markdown emits a report heading', () => {
  const { stdout } = run(['--format', 'markdown'], 'GET /getUsers');
  assert.ok(/# RESTLint report/.test(stdout));
});

test('cli: --format=json equals form works', () => {
  const { stdout } = run(['--format=json'], 'GET /users');
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.violations.length, 0);
});

test('cli: invalid format exits 2', () => {
  const { status } = run(['--format', 'yaml'], 'GET /users');
  assert.equal(status, 2);
});

test('cli: empty input exits 2 with guidance', () => {
  const { status, stderr } = run([], '');
  assert.equal(status, 2);
  assert.ok(/No input/.test(stderr || ''));
});

test('cli: unknown option exits 2', () => {
  const { status } = run(['--nope'], 'GET /users');
  assert.equal(status, 2);
});

test('cli: --max-depth tightens nesting rule', () => {
  const { stdout, status } = run(['--max-depth', '1', '--format', 'json'], 'GET /a/b');
  const parsed = JSON.parse(stdout);
  assert.ok(parsed.violations.some((v) => v.rule === 'deep-nesting'));
  // deep-nesting is a warning -> still exit 0
  assert.equal(status, 0);
});

test('cli: reads OpenAPI JSON from stdin', () => {
  const doc = JSON.stringify({ paths: { '/getUsers': { get: {} } } });
  const { stdout, status } = run(['--format', 'json'], doc);
  const parsed = JSON.parse(stdout);
  assert.ok(parsed.violations.some((v) => v.rule === 'verb-in-path'));
  assert.equal(status, 1);
});
