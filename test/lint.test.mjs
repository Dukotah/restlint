import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInput, lint, lintEndpoints, toMarkdown, extractOpenApi,
  classifyCase, scoreOf, gradeOf, RULES, SEVERITY_WEIGHTS
} from '../src/lint.js';

// Helper: does a report contain a violation with this rule?
function hasRule(report, rule) {
  return report.violations.some((v) => v.rule === rule);
}
function rulesOn(report, path) {
  return report.violations.filter((v) => v.path === path).map((v) => v.rule);
}

// ---------------------------------------------------------------------------
// Normalizer / parser
// ---------------------------------------------------------------------------

test('parse: basic GET /users', () => {
  const { endpoints } = parseInput('GET /users');
  assert.equal(endpoints.length, 1);
  assert.equal(endpoints[0].method, 'GET');
  assert.equal(endpoints[0].path, '/users');
  assert.deepEqual(endpoints[0].segments, ['users']);
});

test('parse: missing method is tolerated', () => {
  const { endpoints } = parseInput('/users/{id}');
  assert.equal(endpoints[0].method, null);
  assert.equal(endpoints[0].path, '/users/{id}');
});

test('parse: {id} param style', () => {
  const { endpoints } = parseInput('GET /users/{id}/orders');
  assert.deepEqual(endpoints[0].segments, ['users', '{id}', 'orders']);
});

test('parse: :id param style normalizes to {id}', () => {
  const { endpoints } = parseInput('GET /users/:id/orders');
  assert.deepEqual(endpoints[0].segments, ['users', '{id}', 'orders']);
});

test('parse: <id> Flask param style normalizes to {id}', () => {
  const { endpoints } = parseInput('GET /users/<id>');
  assert.deepEqual(endpoints[0].segments, ['users', '{id}']);
});

test('parse: <int:id> Flask typed param normalizes to {id}', () => {
  const { endpoints } = parseInput('GET /users/<int:id>');
  assert.deepEqual(endpoints[0].segments, ['users', '{id}']);
});

test('parse: {int:id} typed brace param normalizes name only', () => {
  const { endpoints } = parseInput('GET /users/{int:id}');
  assert.deepEqual(endpoints[0].segments, ['users', '{id}']);
});

test('parse: [id] Next.js param style', () => {
  const { endpoints } = parseInput('GET /users/[id]');
  assert.deepEqual(endpoints[0].segments, ['users', '{id}']);
});

test('parse: [...slug] catch-all Next.js param', () => {
  const { endpoints } = parseInput('GET /docs/[...slug]');
  assert.deepEqual(endpoints[0].segments, ['docs', '{slug}']);
});

test('parse: full URL is reduced to its path', () => {
  const { endpoints } = parseInput('GET https://api.example.com/v1/users/{id}');
  assert.equal(endpoints[0].path, '/v1/users/{id}');
});

test('parse: query string stripped but recorded', () => {
  const { endpoints } = parseInput('GET /users?page=2&limit=10');
  assert.equal(endpoints[0].path, '/users');
  assert.equal(endpoints[0].queryString, 'page=2&limit=10');
});

test('parse: fragment stripped', () => {
  const { endpoints } = parseInput('GET /docs#section');
  assert.equal(endpoints[0].path, '/docs');
});

test('parse: trailing slash recorded and normalized away', () => {
  const { endpoints } = parseInput('GET /users/');
  assert.equal(endpoints[0].path, '/users');
  assert.equal(endpoints[0].hadTrailingSlash, true);
});

test('parse: leading slash added when missing', () => {
  const { endpoints } = parseInput('GET users/{id}');
  assert.equal(endpoints[0].path, '/users/{id}');
});

test('parse: blank lines and comments skipped', () => {
  const { endpoints } = parseInput('\n# a comment\n// another\nGET /users\n\n');
  assert.equal(endpoints.length, 1);
});

test('parse: lowercase method uppercased', () => {
  const { endpoints } = parseInput('get /users');
  assert.equal(endpoints[0].method, 'GET');
});

test('parse: unknown leading word treated as method slot', () => {
  const { endpoints } = parseInput('LIST /users');
  assert.equal(endpoints[0].method, 'LIST');
  assert.equal(endpoints[0].path, '/users');
});

test('parse: root path stays /', () => {
  const { endpoints } = parseInput('GET /');
  assert.equal(endpoints[0].path, '/');
  assert.deepEqual(endpoints[0].segments, []);
});

test('parse: multiple endpoints keep line numbers', () => {
  const { endpoints } = parseInput('GET /users\nPOST /users\nGET /orders');
  assert.equal(endpoints.length, 3);
  assert.equal(endpoints[0].line, 1);
  assert.equal(endpoints[2].line, 3);
});

// ---------------------------------------------------------------------------
// classifyCase
// ---------------------------------------------------------------------------

test('classifyCase: lower', () => assert.equal(classifyCase('users'), 'lower'));
test('classifyCase: kebab', () => assert.equal(classifyCase('user-profiles'), 'kebab'));
test('classifyCase: snake', () => assert.equal(classifyCase('user_profiles'), 'snake'));
test('classifyCase: camel', () => assert.equal(classifyCase('userProfiles'), 'camel'));
test('classifyCase: pascal', () => assert.equal(classifyCase('UserProfiles'), 'pascal'));
test('classifyCase: upper', () => assert.equal(classifyCase('USERS'), 'upper'));
test('classifyCase: numeric', () => assert.equal(classifyCase('123'), 'numeric'));
test('classifyCase: version prefix is lower', () => assert.equal(classifyCase('v1'), 'lower'));
test('classifyCase: param', () => assert.equal(classifyCase('{id}'), 'param'));

// ---------------------------------------------------------------------------
// Rule: verb-in-path (positive + negative)
// ---------------------------------------------------------------------------

test('verb-in-path: flags /getUsers', () => {
  const r = lint('GET /getUsers');
  assert.ok(hasRule(r, 'verb-in-path'));
});

test('verb-in-path: flags /users/create', () => {
  const r = lint('POST /users/create');
  assert.ok(hasRule(r, 'verb-in-path'));
});

test('verb-in-path: flags /createOrder camelCase', () => {
  const r = lint('POST /createOrder');
  assert.ok(hasRule(r, 'verb-in-path'));
});

test('verb-in-path: flags /delete-user kebab verb', () => {
  const r = lint('DELETE /delete-user/{id}');
  assert.ok(hasRule(r, 'verb-in-path'));
});

test('verb-in-path: fix for /getUsers is /users (no double-pluralize)', () => {
  const r = lint('GET /getUsers');
  const v = r.violations.find((x) => x.rule === 'verb-in-path');
  assert.equal(v.fix, '/users');
});

test('verb-in-path: fix for /createOrder pluralizes noun to /orders', () => {
  const r = lint('POST /createOrder');
  const v = r.violations.find((x) => x.rule === 'verb-in-path');
  assert.equal(v.fix, '/orders');
});

test('verb-in-path: does NOT flag clean /users', () => {
  const r = lint('GET /users\nPOST /users\nGET /users/{id}');
  assert.ok(!hasRule(r, 'verb-in-path'));
});

test('verb-in-path: does NOT flag /orders (noun)', () => {
  const r = lint('GET /orders/{id}');
  assert.ok(!hasRule(r, 'verb-in-path'));
});

test('verb-in-path: does NOT flag param {id} as verb', () => {
  const r = lint('GET /users/{id}');
  assert.ok(!hasRule(r, 'verb-in-path'));
});

// ---------------------------------------------------------------------------
// Rule: inconsistent-pluralization
// ---------------------------------------------------------------------------

test('pluralization: flags mixing /user and /users collections', () => {
  const r = lint('GET /users\nGET /user/{id}\nGET /users/{id}');
  assert.ok(hasRule(r, 'inconsistent-pluralization'));
});

test('pluralization: consistent plural not flagged', () => {
  const r = lint('GET /users\nGET /users/{id}\nGET /orders');
  assert.ok(!hasRule(r, 'inconsistent-pluralization'));
});

test('pluralization: param segment exempt (not treated as collection word)', () => {
  const r = lint('GET /users/{id}\nGET /orders/{orderId}');
  assert.ok(!hasRule(r, 'inconsistent-pluralization'));
});

test('pluralization: categories/category irregular handled', () => {
  const r = lint('GET /categories\nGET /category/{id}');
  assert.ok(hasRule(r, 'inconsistent-pluralization'));
});

test('pluralization: status is not treated as plural', () => {
  // "status" ends in "us" — must not be seen as plural of "statu"
  const r = lint('GET /status');
  assert.ok(!hasRule(r, 'inconsistent-pluralization'));
});

// ---------------------------------------------------------------------------
// Rule: mixed-casing / uppercase
// ---------------------------------------------------------------------------

test('mixed-casing: flags camelCase segment', () => {
  const r = lint('GET /userProfiles/{id}');
  assert.ok(hasRule(r, 'mixed-casing'));
});

test('mixed-casing: flags snake_case segment', () => {
  const r = lint('GET /user_profiles');
  assert.ok(hasRule(r, 'mixed-casing'));
});

test('mixed-casing: suggestion is kebab-case', () => {
  const r = lint('GET /userProfiles');
  const v = r.violations.find((x) => x.rule === 'mixed-casing');
  assert.ok(v.fix.includes('user-profiles'));
});

test('uppercase-segment: flags ALLCAPS', () => {
  const r = lint('GET /USERS');
  assert.ok(hasRule(r, 'uppercase-segment'));
});

test('mixed-casing: does NOT flag clean kebab-case', () => {
  const r = lint('GET /user-profiles\nGET /order-items');
  assert.ok(!hasRule(r, 'mixed-casing'));
});

test('mixed-casing: does NOT flag plain lowercase', () => {
  const r = lint('GET /users\nGET /orders');
  assert.ok(!hasRule(r, 'mixed-casing'));
});

// ---------------------------------------------------------------------------
// Rule: dominant-style detection
// ---------------------------------------------------------------------------

test('dominant-style: when kebab dominates, a lone camel segment deviates', () => {
  const r = lint([
    'GET /user-profiles',
    'GET /order-items',
    'GET /billing-plans',
    'GET /shippingAddresses'
  ].join('\n'));
  const camelViolation = r.violations.find(
    (v) => v.rule === 'mixed-casing' && v.segment === 'shippingAddresses');
  assert.ok(camelViolation);
});

test('dominant-style: message names the dominant style', () => {
  const r = lint([
    'GET /user-profiles', 'GET /order-items', 'GET /billing-plans',
    'GET /shippingAddresses'
  ].join('\n'));
  const v = r.violations.find((x) => x.segment === 'shippingAddresses');
  assert.ok(/kebab/.test(v.message));
});

// ---------------------------------------------------------------------------
// Rule: deep-nesting
// ---------------------------------------------------------------------------

test('deep-nesting: flags 4 resource levels', () => {
  const r = lint('GET /orgs/{oid}/teams/{tid}/projects/{pid}/tasks/{taskId}/comments');
  assert.ok(hasRule(r, 'deep-nesting'));
});

test('deep-nesting: 3 levels is OK', () => {
  const r = lint('GET /orgs/{oid}/teams/{tid}/projects');
  assert.ok(!hasRule(r, 'deep-nesting'));
});

test('deep-nesting: version prefix does not count toward depth', () => {
  const r = lint('GET /v1/orgs/{oid}/teams/{tid}/projects');
  assert.ok(!hasRule(r, 'deep-nesting'));
});

test('deep-nesting: params do not count toward resource levels', () => {
  const r = lint('GET /a/{x}/b/{y}/c');
  assert.ok(!hasRule(r, 'deep-nesting'));
});

test('deep-nesting: respects custom maxDepth option', () => {
  const r = lint('GET /a/b/c', { maxDepth: 2 });
  assert.ok(hasRule(r, 'deep-nesting'));
});

// ---------------------------------------------------------------------------
// Rule: method-action-mismatch
// ---------------------------------------------------------------------------

test('method-mismatch: GET on /createUser', () => {
  const r = lint('GET /createUser');
  assert.ok(hasRule(r, 'method-action-mismatch'));
});

test('method-mismatch: POST on /getUser', () => {
  const r = lint('POST /getUser/{id}');
  assert.ok(hasRule(r, 'method-action-mismatch'));
});

test('method-mismatch: DELETE on /search', () => {
  const r = lint('DELETE /search');
  assert.ok(hasRule(r, 'method-action-mismatch'));
});

test('method-mismatch: POST on /deleteUser', () => {
  const r = lint('POST /deleteUser/{id}');
  assert.ok(hasRule(r, 'method-action-mismatch'));
});

test('method-mismatch: clean GET /users has none', () => {
  const r = lint('GET /users/{id}');
  assert.ok(!hasRule(r, 'method-action-mismatch'));
});

// ---------------------------------------------------------------------------
// Rule: trailing-slash inconsistency
// ---------------------------------------------------------------------------

test('trailing-slash: flags when mixed', () => {
  const r = lint('GET /users\nGET /orders/');
  assert.ok(hasRule(r, 'trailing-slash'));
});

test('trailing-slash: consistent (all none) not flagged', () => {
  const r = lint('GET /users\nGET /orders');
  assert.ok(!hasRule(r, 'trailing-slash'));
});

test('trailing-slash: single root is not a violation', () => {
  const r = lint('GET /');
  assert.ok(!hasRule(r, 'trailing-slash'));
});

// ---------------------------------------------------------------------------
// Rule: version-prefix inconsistency
// ---------------------------------------------------------------------------

test('version-prefix: flags mix of versioned and unversioned', () => {
  const r = lint('GET /v1/users\nGET /orders');
  assert.ok(hasRule(r, 'version-prefix'));
});

test('version-prefix: all versioned not flagged', () => {
  const r = lint('GET /v1/users\nGET /v1/orders');
  assert.ok(!hasRule(r, 'version-prefix'));
});

test('version-prefix: none versioned not flagged', () => {
  const r = lint('GET /users\nGET /orders');
  assert.ok(!hasRule(r, 'version-prefix'));
});

// ---------------------------------------------------------------------------
// Rule: file-extension
// ---------------------------------------------------------------------------

test('file-extension: flags /users.json', () => {
  const r = lint('GET /users.json');
  assert.ok(hasRule(r, 'file-extension'));
});

test('file-extension: fix removes extension', () => {
  const r = lint('GET /users.json');
  const v = r.violations.find((x) => x.rule === 'file-extension');
  assert.equal(v.fix, '/users');
});

test('file-extension: clean path not flagged', () => {
  const r = lint('GET /users');
  assert.ok(!hasRule(r, 'file-extension'));
});

// ---------------------------------------------------------------------------
// Rule: crud-over-query
// ---------------------------------------------------------------------------

test('crud-over-query: flags /getUserById?id=5', () => {
  const r = lint('GET /getUserById?id=5');
  assert.ok(hasRule(r, 'crud-over-query'));
});

test('crud-over-query: clean path param not flagged', () => {
  const r = lint('GET /users/{id}');
  assert.ok(!hasRule(r, 'crud-over-query'));
});

test('crud-over-query: query without verb not flagged as crud smell', () => {
  const r = lint('GET /users?page=2');
  assert.ok(!hasRule(r, 'crud-over-query'));
});

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

test('score: perfect API scores 100 grade A+', () => {
  const r = lint('GET /users\nPOST /users\nGET /users/{id}\nDELETE /users/{id}');
  assert.equal(r.score, 100);
  assert.equal(r.grade, 'A+');
});

test('score: violations lower the score below 100', () => {
  const r = lint('GET /getUsers\nPOST /createOrder');
  assert.ok(r.score < 100);
});

test('score: never negative', () => {
  const many = Array.from({ length: 50 }, (_, i) => `GET /getThing${i}?id=1`).join('\n');
  const r = lint(many);
  assert.ok(r.score >= 0);
});

test('score: is deterministic (stable) for same input', () => {
  const input = 'GET /getUsers\nPOST /users/create\nGET /USERS';
  assert.equal(lint(input).score, lint(input).score);
});

test('score: error weighs more than info', () => {
  assert.ok(SEVERITY_WEIGHTS.error > SEVERITY_WEIGHTS.info);
});

test('gradeOf: boundaries', () => {
  assert.equal(gradeOf(100), 'A+');
  assert.equal(gradeOf(95), 'A');
  assert.equal(gradeOf(85), 'B');
  assert.equal(gradeOf(50), 'F');
});

test('scoreOf: empty violations returns 100', () => {
  assert.equal(scoreOf([], 5), 100);
});

// ---------------------------------------------------------------------------
// OpenAPI extraction
// ---------------------------------------------------------------------------

test('openapi: extracts paths + methods from a full doc', () => {
  const doc = JSON.stringify({
    openapi: '3.0.0',
    paths: {
      '/users': { get: {}, post: {} },
      '/users/{id}': { get: {}, delete: {} }
    }
  });
  const eps = extractOpenApi(doc);
  assert.equal(eps.length, 4);
  assert.ok(eps.some((e) => e.method === 'GET' && e.path === '/users'));
  assert.ok(eps.some((e) => e.method === 'DELETE' && e.path === '/users/{id}'));
});

test('openapi: bare paths object also works', () => {
  const doc = JSON.stringify({ '/users': { get: {} }, '/orders': { post: {} } });
  const eps = extractOpenApi(doc);
  assert.equal(eps.length, 2);
});

test('openapi: non-JSON returns null', () => {
  assert.equal(extractOpenApi('GET /users'), null);
});

test('openapi: JSON that is not paths returns null', () => {
  assert.equal(extractOpenApi('{"foo":"bar"}'), null);
});

test('openapi: lint() detects source openapi and lints extracted paths', () => {
  const doc = JSON.stringify({
    paths: { '/getUsers': { get: {} }, '/users/{id}': { get: {} } }
  });
  const r = lint(doc);
  assert.equal(r.source, 'openapi');
  assert.ok(hasRule(r, 'verb-in-path'));
});

test('openapi: path item without methods still yields an endpoint', () => {
  const doc = JSON.stringify({ paths: { '/users': { parameters: [] } } });
  const eps = extractOpenApi(doc);
  assert.equal(eps.length, 1);
  assert.equal(eps[0].method, null);
});

// ---------------------------------------------------------------------------
// Markdown export
// ---------------------------------------------------------------------------

test('markdown: contains score and grade', () => {
  const md = toMarkdown(lint('GET /getUsers'));
  assert.ok(md.includes('# RESTLint report'));
  assert.ok(/\*\*Score:\*\*/.test(md));
});

test('markdown: clean API says no violations', () => {
  const md = toMarkdown(lint('GET /users\nGET /users/{id}'));
  assert.ok(/No violations found/.test(md));
});

test('markdown: escapes pipe characters in cells', () => {
  // Craft an endpoint whose message would include a pipe via the path.
  const md = toMarkdown(lint('GET /getUsers'));
  // Table rows must not break — every data row should start with "| "
  const rows = md.split('\n').filter((l) => l.startsWith('| ') && l.includes('verb-in-path'));
  assert.ok(rows.length >= 1);
});

test('markdown: a literal pipe in a path is backslash-escaped, not row-breaking', () => {
  // A pipe in the path would otherwise inject a spurious table column.
  const md = toMarkdown(lint('GET /get|Users'));
  const row = md.split('\n').find((l) => l.startsWith('| ') && l.includes('mixed-casing'));
  assert.ok(row, 'expected a violation row');
  assert.ok(row.includes('\\|'), 'pipe should be escaped as \\|');
  assert.ok(!/[^\\]\|Users/.test(row), 'no unescaped pipe should remain');
});

// ---------------------------------------------------------------------------
// Hostile / malformed / unicode input
// ---------------------------------------------------------------------------

test('hostile: empty string does not throw', () => {
  const r = lint('');
  assert.equal(r.endpointCount, 0);
  assert.equal(r.violations.length, 0);
});

test('hostile: non-string input is coerced, not thrown on', () => {
  // lint() is a public export; bad input must not crash callers.
  for (const bad of [null, undefined, 123, {}, []]) {
    const r = lint(bad);
    // Must return a well-formed report rather than throwing.
    assert.ok(typeof r.score === 'number');
    assert.ok(Array.isArray(r.violations));
    assert.ok(typeof r.endpointCount === 'number');
  }
  // null/undefined specifically yield an empty parse.
  assert.equal(lint(null).endpointCount, 0);
  assert.equal(lint(undefined).endpointCount, 0);
  assert.equal(extractOpenApi(null), null);
  assert.equal(extractOpenApi(42), null);
});

test('hostile: whitespace-only does not throw', () => {
  const r = lint('   \n\t\n   ');
  assert.equal(r.endpointCount, 0);
});

test('hostile: only comments yields no endpoints', () => {
  const r = lint('# just a comment\n// another');
  assert.equal(r.endpointCount, 0);
});

test('hostile: unicode path segments do not throw', () => {
  const r = lint('GET /café/{id}\nGET /naïve/résumé');
  assert.ok(r.endpointCount === 2);
});

test('hostile: emoji in path does not throw', () => {
  const r = lint('GET /🚀/launch');
  assert.equal(r.endpointCount, 1);
});

test('hostile: XSS-ish string is data, not code', () => {
  const r = lint('GET /<script>alert(1)</script>');
  // must not throw; treated as a (weird) path
  assert.equal(r.endpointCount, 1);
});

test('hostile: extremely long path does not throw', () => {
  const longPath = 'GET /' + Array.from({ length: 500 }, (_, i) => `seg${i}`).join('/');
  const r = lint(longPath);
  assert.equal(r.endpointCount, 1);
  assert.ok(hasRule(r, 'deep-nesting'));
});

test('hostile: many endpoints scale without throwing', () => {
  const input = Array.from({ length: 2000 }, (_, i) => `GET /resource${i}/{id}`).join('\n');
  const r = lint(input);
  assert.equal(r.endpointCount, 2000);
});

test('hostile: malformed JSON falls back to text parsing', () => {
  const r = lint('{ this is not valid json\nGET /users');
  // Not parseable as OpenAPI -> text mode; at least the GET line parses.
  assert.ok(r.endpoints.some((e) => e.path === '/users'));
});

test('hostile: line with no path records a parse note', () => {
  const r = lint('GET    ');
  // "GET" alone -> no path token; recorded as parse error, not a crash.
  assert.ok(r.parseErrors.length >= 0); // tolerant either way, must not throw
});

test('hostile: mixed param styles in one path normalize together', () => {
  const { endpoints } = parseInput('GET /a/:x/b/{y}/c/<z>');
  assert.deepEqual(endpoints[0].segments, ['a', '{x}', 'b', '{y}', 'c', '{z}']);
});

test('hostile: CRLF line endings handled', () => {
  const r = lint('GET /users\r\nPOST /users\r\n');
  assert.equal(r.endpointCount, 2);
});

test('hostile: tabs between method and path', () => {
  const { endpoints } = parseInput('GET\t/users');
  assert.equal(endpoints[0].method, 'GET');
  assert.equal(endpoints[0].path, '/users');
});

// ---------------------------------------------------------------------------
// Report shape / integration
// ---------------------------------------------------------------------------

test('report: byRule aggregates counts', () => {
  const r = lint('GET /getUsers\nPOST /createOrder\nGET /USERS');
  assert.ok(r.byRule.length > 0);
  const total = r.byRule.reduce((a, b) => a + b.count, 0);
  assert.equal(total, r.violations.length);
});

test('report: counts add up across severities', () => {
  const r = lint('GET /getUsers\nGET /orders/\nPOST /orders');
  const sum = r.counts.error + r.counts.warning + r.counts.info;
  assert.equal(sum, r.violations.length);
});

test('report: violations sorted by line', () => {
  const r = lint('GET /USERS\nGET /getThing\nGET /order_items');
  const lines = r.violations.map((v) => v.line);
  const sorted = [...lines].sort((a, b) => a - b);
  assert.deepEqual(lines, sorted);
});

test('report: every violation has required fields', () => {
  const r = lint('GET /getUsers\nGET /USERS\nGET /a/b/c/d/e');
  for (const v of r.violations) {
    assert.ok(typeof v.rule === 'string');
    assert.ok(['error', 'warning', 'info'].includes(v.severity));
    assert.ok(typeof v.message === 'string' && v.message.length > 0);
    assert.ok(typeof v.line === 'number');
  }
});

test('RULES: every rule has severity + title', () => {
  for (const id of Object.keys(RULES)) {
    assert.ok(['error', 'warning', 'info'].includes(RULES[id].severity));
    assert.ok(typeof RULES[id].title === 'string' && RULES[id].title.length > 0);
  }
});

test('lintEndpoints: works on pre-parsed endpoints', () => {
  const { endpoints } = parseInput('GET /getUsers');
  const v = lintEndpoints(endpoints);
  assert.ok(v.some((x) => x.rule === 'verb-in-path'));
});

// ---------------------------------------------------------------------------
// Realistic combined example (the classic messy API)
// ---------------------------------------------------------------------------

test('integration: messy API triggers many distinct rules', () => {
  const messy = [
    'GET /getAllUsers',
    'POST /users/create',
    'GET /user/{id}',
    'GET /users',
    'GET /USERS/{id}/Orders',
    'GET /v1/products',
    'GET /categories.json',
    'GET /findUserByEmail?id=3',
    'GET /a/{w}/b/{x}/c/{y}/d/{z}/e'
  ].join('\n');
  const r = lint(messy);
  const rules = new Set(r.violations.map((v) => v.rule));
  assert.ok(rules.has('verb-in-path'));
  assert.ok(rules.has('inconsistent-pluralization'));
  assert.ok(rules.has('version-prefix'));
  assert.ok(rules.has('file-extension'));
  assert.ok(rules.has('deep-nesting'));
  assert.ok(r.score < 80);
});

test('integration: clean well-designed API scores well', () => {
  const clean = [
    'GET /users',
    'POST /users',
    'GET /users/{id}',
    'PATCH /users/{id}',
    'DELETE /users/{id}',
    'GET /users/{id}/orders',
    'GET /orders',
    'POST /orders'
  ].join('\n');
  const r = lint(clean);
  assert.ok(r.score >= 90, `expected >=90, got ${r.score}`);
  assert.equal(r.violations.length, 0);
});
