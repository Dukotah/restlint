// Thin DOM glue for RESTLint. All linting is done by the pure src/lint.js.
// User input is ONLY ever inserted into the DOM via textContent / escaped
// helpers — never innerHTML with raw input.

import { lint, toMarkdown, RULES } from './lint.js';
import { EXAMPLES } from './examples.js';

const $ = (sel) => document.querySelector(sel);

const input = $('#input');
const resultsPanel = $('#results');
const toastEl = $('#toast');

// --- escaping helper (used only for building small fragments) ---
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Create an element with class + textContent (safe).
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

let lastReport = null;

function ringColor(score) {
  if (score >= 80) return getColor('--success');
  if (score >= 60) return getColor('--warning');
  return getColor('--error');
}
function getColor(v) {
  return getComputedStyle(document.documentElement).getPropertyValue(v).trim() || '#58a6ff';
}

function renderScorecard(report) {
  const card = el('div', 'scorecard');

  // SVG ring
  const r = 36;
  const circ = 2 * Math.PI * r;
  const pct = report.score / 100;
  const color = ringColor(report.score);
  const ring = el('div', 'score-ring');
  ring.innerHTML =
    `<svg width="84" height="84" viewBox="0 0 84 84" aria-hidden="true">
       <circle cx="42" cy="42" r="${r}" fill="none" stroke="#232a36" stroke-width="7"></circle>
       <circle cx="42" cy="42" r="${r}" fill="none" stroke="${esc(color)}" stroke-width="7"
         stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}"
         stroke-dashoffset="${(circ * (1 - pct)).toFixed(1)}"></circle>
     </svg>`;
  const num = el('div', 'num', String(report.score));
  ring.appendChild(num);
  card.appendChild(ring);

  const meta = el('div', 'score-meta');
  const grade = el('div', 'grade', report.grade);
  grade.style.color = color;
  meta.appendChild(grade);
  meta.appendChild(el('div', 'score-line',
    `${report.endpointCount} endpoint${report.endpointCount === 1 ? '' : 's'} analyzed` +
    (report.source === 'openapi' ? ' (from OpenAPI paths)' : '')));

  const chips = el('div', 'sev-chips');
  chips.appendChild(el('span', 'chip error', `${report.counts.error} error`));
  chips.appendChild(el('span', 'chip warning', `${report.counts.warning} warning`));
  chips.appendChild(el('span', 'chip info', `${report.counts.info} info`));
  meta.appendChild(chips);
  card.appendChild(meta);

  return card;
}

function renderViolation(v) {
  const item = el('div', 'viol');

  const top = el('div', 'viol-top');
  top.appendChild(el('span', `badge ${v.severity}`, v.severity));
  top.appendChild(el('span', 'rule-id', v.rule));
  const ep = `${v.method ? v.method + ' ' : ''}${v.path}`;
  top.appendChild(el('span', 'viol-ep', ep));
  top.appendChild(el('span', 'viol-line', `line ${v.line}`));
  item.appendChild(top);

  item.appendChild(el('p', 'viol-msg', v.message));

  if (v.fix) {
    const fix = el('div', 'viol-fix');
    fix.appendChild(el('span', 'k', 'fix  '));
    fix.appendChild(document.createTextNode(v.fix));
    item.appendChild(fix);
  }
  return item;
}

function renderRuleBreakdown(report) {
  if (report.byRule.length === 0) return null;
  const box = el('div', 'rule-breakdown');
  box.appendChild(el('h3', null, 'By rule'));
  for (const r of report.byRule) {
    const row = el('div', 'rb-row');
    row.appendChild(el('span', 'rb-count', String(r.count)));
    row.appendChild(el('span', `rb-dot ${r.severity}`));
    row.appendChild(el('span', null, r.title));
    box.appendChild(row);
  }
  return box;
}

function render(report) {
  lastReport = report;
  resultsPanel.textContent = '';

  // Head with actions
  const head = el('div', 'panel-head');
  head.appendChild(el('h2', null, 'Results'));
  const actions = el('div');
  actions.style.display = 'flex';
  actions.style.gap = '8px';
  const copyBtn = el('button', 'btn secondary', 'Copy Markdown');
  copyBtn.style.padding = '5px 12px';
  copyBtn.style.fontSize = '12.5px';
  copyBtn.addEventListener('click', copyMarkdown);
  copyBtn.disabled = report.endpointCount === 0;
  actions.appendChild(copyBtn);
  head.appendChild(actions);
  resultsPanel.appendChild(head);

  if (report.endpointCount === 0) {
    const empty = el('div', 'empty');
    empty.appendChild(el('div', null, 'Paste an endpoint list to see the report.'));
    const hint = el('div', null, 'One endpoint per line, e.g. "GET /users/{id}/orders". OpenAPI JSON works too.');
    hint.style.marginTop = '8px';
    hint.style.fontSize = '13px';
    hint.style.color = 'var(--text-dim)';
    empty.appendChild(hint);
    resultsPanel.appendChild(empty);
    return;
  }

  resultsPanel.appendChild(renderScorecard(report));

  if (report.parseErrors.length) {
    const pe = el('div', 'parse-errs');
    pe.appendChild(el('strong', null, `${report.parseErrors.length} line(s) could not be parsed:`));
    const ul = el('ul');
    for (const e of report.parseErrors.slice(0, 20)) {
      ul.appendChild(el('li', null, `Line ${e.line}: ${e.message}`));
    }
    pe.appendChild(ul);
    const wrapPe = el('div');
    wrapPe.style.padding = '14px 16px 0';
    wrapPe.appendChild(pe);
    resultsPanel.appendChild(wrapPe);
  }

  const body = el('div', 'results-body');
  if (report.violations.length === 0) {
    const clean = el('div', 'clean');
    clean.appendChild(el('div', 'big good', '✓'));
    clean.appendChild(el('div', null, 'No violations found. Clean, consistent API.'));
    body.appendChild(clean);
  } else {
    for (const v of report.violations) body.appendChild(renderViolation(v));
  }
  resultsPanel.appendChild(body);

  const rb = renderRuleBreakdown(report);
  if (rb) resultsPanel.appendChild(rb);
}

function run() {
  const text = input.value;
  const report = lint(text);
  render(report);
  updateHash(text);
}

// --- clipboard ---
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), 1800);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    // Fallback for older/insecure contexts.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(okMsg); }
    catch { toast('Copy failed — select and copy manually.'); }
    document.body.removeChild(ta);
  }
}

function copyMarkdown() {
  if (!lastReport) return;
  copyText(toMarkdown(lastReport), 'Markdown report copied.');
}

// --- URL hash (share/restore) ---
function updateHash(text) {
  try {
    const encoded = encodeURIComponent(text);
    // Keep hash reasonable — only sync when non-huge.
    if (encoded.length < 6000) {
      history.replaceState(null, '', '#src=' + encoded);
    }
  } catch { /* ignore */ }
}

function restoreFromHash() {
  const h = location.hash;
  if (h.startsWith('#src=')) {
    try {
      input.value = decodeURIComponent(h.slice('#src='.length));
      return true;
    } catch { /* ignore */ }
  }
  return false;
}

// --- examples ---
function loadExample(key) {
  const ex = EXAMPLES[key];
  if (!ex) return;
  input.value = ex.text;
  run();
  input.scrollTop = 0;
}

function buildExampleButtons() {
  const bar = $('#examples');
  for (const key of Object.keys(EXAMPLES)) {
    const btn = el('button', 'example-btn', EXAMPLES[key].label);
    btn.type = 'button';
    btn.addEventListener('click', () => loadExample(key));
    bar.appendChild(btn);
  }
}

function buildRuleReference() {
  const grid = $('#rule-cards');
  const descriptions = {
    'verb-in-path': 'Resources should be nouns. Verbs like get/create/delete belong in the HTTP method, not the URL.',
    'inconsistent-pluralization': 'Collections should be consistently plural. Mixing /user and /users is confusing.',
    'mixed-casing': 'Pick one casing style. Lowercase kebab-case reads best and stays consistent.',
    'deep-nesting': 'More than three resource levels is hard to consume. Flatten deep hierarchies.',
    'method-action-mismatch': 'The HTTP method should match intent. GET on /create... contradicts itself.',
    'trailing-slash': 'Use trailing slashes everywhere or nowhere — not a mix.',
    'version-prefix': 'If you version one route (/v1/...), version them all.',
    'file-extension': 'Use the Accept header for content negotiation, not .json in the path.',
    'crud-over-query': 'Identify a resource with a path parameter, not /getX?id=1.',
    'uppercase-segment': 'Path segments should be lowercase.'
  };
  const examples = {
    'verb-in-path': 'GET /getUsers → GET /users',
    'inconsistent-pluralization': '/user + /users → /users',
    'mixed-casing': '/userProfiles → /user-profiles',
    'deep-nesting': '/a/{i}/b/{j}/c/{k}/d',
    'method-action-mismatch': 'POST /getUser',
    'trailing-slash': '/users vs /orders/',
    'version-prefix': '/v1/users + /orders',
    'file-extension': '/users.json → /users',
    'crud-over-query': '/getUserById?id=5',
    'uppercase-segment': '/USERS → /users'
  };
  for (const id of Object.keys(RULES)) {
    const card = el('div', 'rule-card');
    const rh = el('div', 'rc-head');
    rh.appendChild(el('span', `badge ${RULES[id].severity}`, RULES[id].severity));
    rh.appendChild(el('h4', null, RULES[id].title));
    card.appendChild(rh);
    card.appendChild(el('p', null, descriptions[id] || ''));
    const codeWrap = el('p');
    codeWrap.style.marginTop = '8px';
    const code = el('code', null, examples[id] || id);
    codeWrap.appendChild(code);
    card.appendChild(codeWrap);
    grid.appendChild(card);
  }
}

// --- init ---
function init() {
  buildExampleButtons();
  buildRuleReference();

  $('#lint-btn').addEventListener('click', run);
  $('#clear-btn').addEventListener('click', () => {
    input.value = '';
    run();
    input.focus();
  });

  // Live lint (debounced) as the user types.
  let t;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(run, 250);
  });

  // Ctrl/Cmd+Enter to lint.
  input.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      run();
    }
  });

  if (!restoreFromHash()) {
    input.value = EXAMPLES.messy.text;
  }
  run();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
