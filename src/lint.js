// RESTLint core engine — pure, dependency-free, NO DOM access.
// Analyzes REST API endpoint naming conventions and reports violations.
//
// Public API:
//   parseInput(text)            -> { endpoints, parseErrors }
//   lint(text, options?)        -> full report object
//   lintEndpoints(endpoints, o) -> report from already-parsed endpoints
//   toMarkdown(report)          -> Markdown string
//   RULES                       -> rule metadata (id/severity/title)
//   SEVERITY_WEIGHTS            -> deduction weights
//
// An "endpoint" is { method, path, segments, raw, line }.
// `method` is uppercased or null. `path` is normalized (leading slash,
// no trailing slash except root, no query string). `segments` is the split
// path with params normalized to the {param} form.

const HTTP_METHODS = new Set([
  'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'
]);

// Severity weights used for scoring (points deducted per violation).
export const SEVERITY_WEIGHTS = {
  error: 8,
  warning: 4,
  info: 1
};

// Verbs that should not appear as path segments (resources are nouns).
const ACTION_VERBS = new Set([
  'get', 'post', 'put', 'patch', 'delete', 'fetch', 'list', 'create',
  'update', 'remove', 'add', 'edit', 'find', 'search', 'retrieve',
  'save', 'insert', 'destroy', 'do', 'make', 'set', 'load', 'read',
  'write', 'send', 'submit', 'process', 'handle', 'execute', 'run',
  'view', 'show', 'display', 'register', 'signup', 'signin', 'login',
  'logout', 'authenticate', 'validate', 'check', 'upload', 'download',
  'import', 'export', 'generate', 'compute', 'calculate', 'clear',
  'reset', 'cancel', 'approve', 'reject', 'enable', 'disable'
]);

// Verbs that clearly imply a read (GET) for method-mismatch detection.
const READ_VERBS = new Set([
  'get', 'fetch', 'list', 'find', 'search', 'retrieve', 'read', 'view',
  'show', 'display', 'load'
]);
// Verbs that clearly imply a write/create.
const CREATE_VERBS = new Set([
  'create', 'add', 'insert', 'register', 'signup', 'new', 'make'
]);
// Verbs that clearly imply a delete.
const DELETE_VERBS = new Set([
  'delete', 'remove', 'destroy'
]);

// -------------------------------------------------------------------------
// Normalization helpers
// -------------------------------------------------------------------------

// Detect and normalize a path parameter segment into `{name}` form.
// Handles {id}, :id, <id>, <int:id>, [id]. Returns { isParam, name, canonical }.
function normalizeSegment(seg) {
  if (seg === '') return { isParam: false, name: '', canonical: '' };

  // {id} or {int:id}
  let m = seg.match(/^\{(.+)\}$/);
  if (m) {
    const inner = m[1];
    const name = inner.includes(':') ? inner.split(':').pop() : inner;
    return { isParam: true, name, canonical: `{${name}}` };
  }
  // :id  (Express / Rails style)
  m = seg.match(/^:(.+)$/);
  if (m) return { isParam: true, name: m[1], canonical: `{${m[1]}}` };
  // <id> or <int:id>  (Flask style)
  m = seg.match(/^<(.+)>$/);
  if (m) {
    const inner = m[1];
    const name = inner.includes(':') ? inner.split(':').pop() : inner;
    return { isParam: true, name, canonical: `{${name}}` };
  }
  // [id] or [...slug]  (Next.js style)
  m = seg.match(/^\[(\.\.\.)?(.+)\]$/);
  if (m) return { isParam: true, name: m[2], canonical: `{${m[2]}}` };

  return { isParam: false, name: seg, canonical: seg };
}

// Turn one raw line into an endpoint object, or null if it's blank/comment.
function parseLine(rawLine, lineNumber) {
  const trimmed = rawLine.trim();
  if (trimmed === '') return { endpoint: null, error: null };
  // Skip comment lines (# or //).
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return { endpoint: null, error: null };
  }

  // Split off an optional leading method token.
  let method = null;
  let rest = trimmed;
  const parts = trimmed.split(/\s+/);
  if (parts.length > 1 && HTTP_METHODS.has(parts[0].toUpperCase())) {
    method = parts[0].toUpperCase();
    rest = parts.slice(1).join(' ');
  } else if (parts.length > 1 && /^[A-Za-z]+$/.test(parts[0]) &&
             !parts[0].includes('/') && parts[1].startsWith('/')) {
    // A leading word that isn't a known method but looks like a method slot.
    method = parts[0].toUpperCase();
    rest = parts.slice(1).join(' ');
  }

  // If there are still multiple whitespace-separated tokens, the path is the
  // token that contains a slash (or the first one).
  if (/\s/.test(rest)) {
    const tok = rest.split(/\s+/).find((t) => t.includes('/')) ||
                rest.split(/\s+/)[0];
    rest = tok;
  }

  let pathPart = rest;

  // Strip a full URL down to its path.
  const urlMatch = pathPart.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+(\/.*)?$/);
  if (urlMatch) {
    pathPart = urlMatch[1] || '/';
  }

  // Drop query string and fragment (but remember there was a query).
  let queryString = '';
  const qIdx = pathPart.indexOf('?');
  if (qIdx !== -1) {
    queryString = pathPart.slice(qIdx + 1);
    pathPart = pathPart.slice(0, qIdx);
  }
  const hashIdx = pathPart.indexOf('#');
  if (hashIdx !== -1) pathPart = pathPart.slice(0, hashIdx);

  if (pathPart === '') {
    return {
      endpoint: null,
      error: { line: lineNumber, raw: rawLine, message: 'No path found on this line.' }
    };
  }

  // Record trailing-slash presence before we normalize it away.
  const hadTrailingSlash = pathPart.length > 1 && pathPart.endsWith('/');

  // Ensure leading slash.
  if (!pathPart.startsWith('/')) pathPart = '/' + pathPart;

  // Split into segments (drop empty from leading slash; keep detection of
  // trailing slash separately).
  const rawSegments = pathPart.split('/').slice(1).filter((s, i, arr) => {
    // keep everything except a trailing empty produced by trailing slash
    return !(s === '' && i === arr.length - 1);
  });

  const segInfos = rawSegments.map(normalizeSegment);
  const canonicalSegments = segInfos.map((s) => s.canonical);
  const normalizedPath = '/' + canonicalSegments.join('/');

  return {
    endpoint: {
      method,
      path: normalizedPath === '/' ? '/' : normalizedPath,
      rawPath: pathPart,
      segments: canonicalSegments,
      segInfos,
      hadTrailingSlash,
      queryString,
      raw: rawLine.trim(),
      line: lineNumber
    },
    error: null
  };
}

// -------------------------------------------------------------------------
// OpenAPI detection / extraction
// -------------------------------------------------------------------------

// If the text is a JSON OpenAPI/Swagger doc (or a bare paths object),
// extract endpoints. Returns array of { method, path } or null if not JSON.
export function extractOpenApi(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!(t.startsWith('{') || t.startsWith('['))) return null;
  let doc;
  try {
    doc = JSON.parse(t);
  } catch {
    return null;
  }
  if (doc === null || typeof doc !== 'object') return null;

  // paths object could be at doc.paths (OpenAPI/Swagger) or be the doc itself.
  let paths = null;
  if (doc.paths && typeof doc.paths === 'object') {
    paths = doc.paths;
  } else {
    // Heuristic: a bare paths object — keys start with '/'.
    const keys = Object.keys(doc);
    if (keys.length > 0 && keys.every((k) => k.startsWith('/'))) {
      paths = doc;
    }
  }
  if (!paths) return null;

  const out = [];
  for (const p of Object.keys(paths)) {
    if (!p.startsWith('/')) continue;
    const item = paths[p];
    if (!item || typeof item !== 'object') continue;
    const methodKeys = Object.keys(item).filter((k) =>
      HTTP_METHODS.has(k.toUpperCase()));
    if (methodKeys.length === 0) {
      out.push({ method: null, path: p });
    } else {
      for (const mk of methodKeys) {
        out.push({ method: mk.toUpperCase(), path: p });
      }
    }
  }
  return out.length > 0 ? out : null;
}

// -------------------------------------------------------------------------
// Parsing entry point
// -------------------------------------------------------------------------

export function parseInput(text) {
  const parseErrors = [];
  const endpoints = [];

  // Defensive: this is a public API. Coerce non-string input to a string
  // rather than throwing (null/undefined/number all become empty-ish text).
  if (typeof text !== 'string') {
    text = text == null ? '' : String(text);
  }

  const openApi = extractOpenApi(text);
  if (openApi) {
    let ln = 1;
    for (const e of openApi) {
      const { endpoint, error } = parseLine(
        (e.method ? e.method + ' ' : '') + e.path, ln++);
      if (endpoint) {
        endpoint.fromOpenApi = true;
        endpoints.push(endpoint);
      } else if (error) {
        parseErrors.push(error);
      }
    }
    return { endpoints, parseErrors, source: 'openapi' };
  }

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const { endpoint, error } = parseLine(lines[i], i + 1);
    if (endpoint) endpoints.push(endpoint);
    if (error) parseErrors.push(error);
  }
  return { endpoints, parseErrors, source: 'text' };
}

// -------------------------------------------------------------------------
// Casing helpers
// -------------------------------------------------------------------------

// Classify the casing style of a literal (non-param) segment.
// Returns one of: 'lower', 'kebab', 'snake', 'camel', 'pascal', 'upper',
// 'mixed', 'numeric', 'other'.
export function classifyCase(seg) {
  if (seg === '') return 'other';
  if (/^\{.*\}$/.test(seg)) return 'param';
  if (/^\d+$/.test(seg)) return 'numeric';
  // version prefix like v1, v2, v10 — treat as lower (not a naming smell).
  if (/^v\d+$/.test(seg)) return 'lower';

  const hasUpper = /[A-Z]/.test(seg);
  const hasLower = /[a-z]/.test(seg);
  const hasDash = seg.includes('-');
  const hasUnderscore = seg.includes('_');

  if (hasDash && !hasUnderscore && !hasUpper) return 'kebab';
  if (hasUnderscore && !hasDash && !hasUpper) return 'snake';
  if (hasDash && hasUnderscore) return 'mixed';
  if (!hasUpper && !hasDash && !hasUnderscore) return 'lower';
  if (hasUpper && hasLower) {
    if (/^[a-z][a-zA-Z0-9]*$/.test(seg)) return 'camel';
    if (/^[A-Z][a-zA-Z0-9]*$/.test(seg)) return 'pascal';
    return 'mixed';
  }
  if (hasUpper && !hasLower) return 'upper';
  return 'other';
}

// The "clean" styles we don't flag (consistency permitting).
const CLEAN_STYLES = new Set(['lower', 'kebab']);

// -------------------------------------------------------------------------
// Pluralization helpers (lightweight, good-enough English)
// -------------------------------------------------------------------------

function isPlural(word) {
  const w = word.toLowerCase();
  if (w.length < 3) return false;
  // Common irregulars that are plural.
  if (['people', 'children', 'men', 'women', 'data', 'media'].includes(w)) return true;
  if (['status', 'series', 'species', 'news', 'address', 'process',
       'access', 'progress', 'analysis', 'basis', 'bus', 'gas',
       'business', 'class', 'pass', 'boss', 'kiss', 'miss'].includes(w)) return false;
  if (w.endsWith('ss')) return false;      // address, class
  if (w.endsWith('us')) return false;      // status, bonus
  if (w.endsWith('ies')) return true;      // categories
  if (w.endsWith('ses') || w.endsWith('xes') || w.endsWith('zes') ||
      w.endsWith('ches') || w.endsWith('shes')) return true;
  if (w.endsWith('s')) return true;
  return false;
}

function isSingular(word) {
  return !isPlural(word);
}

function pluralize(word) {
  const w = word;
  if (/[^aeiou]y$/i.test(w)) return w.slice(0, -1) + 'ies';
  if (/(s|x|z|ch|sh)$/i.test(w)) return w + 'es';
  return w + 's';
}

// -------------------------------------------------------------------------
// Rule metadata
// -------------------------------------------------------------------------

export const RULES = {
  'verb-in-path': { severity: 'error', title: 'Verb in resource path' },
  'inconsistent-pluralization': { severity: 'warning', title: 'Inconsistent pluralization' },
  'mixed-casing': { severity: 'warning', title: 'Inconsistent casing' },
  'deep-nesting': { severity: 'warning', title: 'Excessive nesting depth' },
  'method-action-mismatch': { severity: 'error', title: 'HTTP method / action mismatch' },
  'trailing-slash': { severity: 'info', title: 'Inconsistent trailing slash' },
  'version-prefix': { severity: 'warning', title: 'Inconsistent version prefix' },
  'file-extension': { severity: 'warning', title: 'File extension in path' },
  'crud-over-query': { severity: 'error', title: 'CRUD-over-query smell' },
  'uppercase-segment': { severity: 'warning', title: 'Uppercase path segment' }
};

// -------------------------------------------------------------------------
// The rule engine
// -------------------------------------------------------------------------

function push(violations, v) { violations.push(v); }

// Rebuild a path from segments, replacing one segment.
function pathWith(segments, index, replacement) {
  const copy = segments.slice();
  copy[index] = replacement;
  return '/' + copy.join('/');
}

// Detect the dominant casing style across all literal segments.
function detectDominantStyle(endpoints) {
  const counts = {};
  for (const ep of endpoints) {
    for (const s of ep.segInfos) {
      if (s.isParam) continue;
      const style = classifyCase(s.canonical);
      if (style === 'numeric' || style === 'param') continue;
      counts[style] = (counts[style] || 0) + 1;
    }
  }
  let dominant = null;
  let max = -1;
  // Prefer clean styles on ties by iterating clean first.
  const order = ['lower', 'kebab', 'snake', 'camel', 'pascal', 'upper', 'mixed', 'other'];
  for (const style of order) {
    if ((counts[style] || 0) > max) {
      max = counts[style] || 0;
      dominant = style;
    }
  }
  return { dominant, counts };
}

export function lintEndpoints(endpoints, options = {}) {
  const maxDepth = options.maxDepth ?? 3;
  const violations = [];

  // --- Global passes needed for cross-endpoint rules ---

  // (a) Casing dominance.
  const { dominant } = detectDominantStyle(endpoints);

  // (b) Version-prefix consistency: does at least one endpoint have a version
  //     prefix (v1, v2...) as its first segment?
  let anyVersioned = false;
  let anyUnversioned = false;
  for (const ep of endpoints) {
    if (ep.segments.length === 0) continue;
    if (/^v\d+$/.test(ep.segments[0])) anyVersioned = true;
    else anyUnversioned = true;
  }
  const versionMixed = anyVersioned && anyUnversioned;

  // (c) Trailing-slash consistency.
  let anyTrailing = false;
  let anyNoTrailing = false;
  for (const ep of endpoints) {
    if (ep.path === '/') continue;
    if (ep.hadTrailingSlash) anyTrailing = true;
    else anyNoTrailing = true;
  }
  const trailingMixed = anyTrailing && anyNoTrailing;

  // (d) Pluralization: for each "collection word" (a literal segment that is
  //     the last segment of its path, or is immediately followed by a param),
  //     track singular vs plural usage by lemma.
  const lemmaUsage = new Map(); // lemma -> {plural:count, singular:count, forms:Set}
  const lemmaOf = (word) => {
    const w = word.toLowerCase();
    if (isPlural(w)) {
      // crude singularize for lemma key
      if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
      if (w.endsWith('ses') || w.endsWith('xes') || w.endsWith('zes') ||
          w.endsWith('ches') || w.endsWith('shes')) return w.slice(0, -2);
      if (w.endsWith('s')) return w.slice(0, -1);
    }
    return w;
  };
  const isCollectionSegment = (ep, idx) => {
    // A collection segment is a resource collection: last segment, or the
    // segment right before a param segment.
    if (idx === ep.segInfos.length - 1) return true;
    const next = ep.segInfos[idx + 1];
    return next && next.isParam;
  };
  for (const ep of endpoints) {
    ep.segInfos.forEach((s, idx) => {
      if (s.isParam) return;
      if (/^v\d+$/.test(s.canonical)) return;
      if (!isCollectionSegment(ep, idx)) return;
      const word = s.canonical;
      if (!/^[a-zA-Z][a-zA-Z-]*$/.test(word)) return;
      const lemma = lemmaOf(word);
      if (!lemmaUsage.has(lemma)) {
        lemmaUsage.set(lemma, { plural: 0, singular: 0, forms: new Set() });
      }
      const rec = lemmaUsage.get(lemma);
      rec.forms.add(word);
      if (isPlural(word)) rec.plural++; else rec.singular++;
    });
  }

  // --- Per-endpoint passes ---
  for (const ep of endpoints) {
    // Rule: verb-in-path
    ep.segInfos.forEach((s, idx) => {
      if (s.isParam) return;
      const seg = s.canonical;
      // split camelCase like createOrder -> ['create','Order']
      const firstWord = seg.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[-_ ]/)[0].toLowerCase();
      const looksActiony = /[A-Z]/.test(seg) && /^[a-z]/.test(seg); // camelCase verbNoun
      if (ACTION_VERBS.has(firstWord) &&
          (looksActiony || ACTION_VERBS.has(seg.toLowerCase()) ||
           /^(get|post|put|delete|create|update|fetch|list|search|find|remove|add)[-_A-Z]/.test(seg))) {
        // Suggest dropping the verb; keep the noun part if compound.
        const noun = seg.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .split(/[-_ ]/).slice(1).join('-').toLowerCase();
        const nounForm = noun ? (isPlural(noun) ? noun : pluralize(noun)) : '';
        const suggestion = noun
          ? pathWith(ep.segments, idx, nounForm)
          : `use the HTTP method (${firstWord} implied) instead of the path`;
        push(violations, {
          rule: 'verb-in-path',
          severity: RULES['verb-in-path'].severity,
          line: ep.line,
          method: ep.method,
          path: ep.path,
          segment: seg,
          message: `"${seg}" contains the action verb "${firstWord}". REST resources are nouns; express the action with the HTTP method.`,
          fix: noun ? suggestion : `${ep.method || firstWord.toUpperCase()} ${pathWith(ep.segments, idx, '…').replace('/…', '')}`
        });
      } else if (ACTION_VERBS.has(seg.toLowerCase())) {
        push(violations, {
          rule: 'verb-in-path',
          severity: RULES['verb-in-path'].severity,
          line: ep.line,
          method: ep.method,
          path: ep.path,
          segment: seg,
          message: `"${seg}" is an action verb. REST resources should be nouns; express the action with the HTTP method.`,
          fix: `Drop "/${seg}" and use ${ep.method || 'the right method'} on the resource.`
        });
      }
    });

    // Rule: method-action-mismatch & crud-over-query
    if (ep.method) {
      ep.segInfos.forEach((s) => {
        if (s.isParam) return;
        const first = s.canonical.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .split(/[-_ ]/)[0].toLowerCase();
        const whole = s.canonical.toLowerCase();
        const verb = READ_VERBS.has(first) || CREATE_VERBS.has(first) ||
                     DELETE_VERBS.has(first) ? first : (
          READ_VERBS.has(whole) || CREATE_VERBS.has(whole) || DELETE_VERBS.has(whole) ? whole : null);
        if (!verb) return;
        let mismatch = null;
        if (READ_VERBS.has(verb) &&
            (ep.method === 'POST' || ep.method === 'PUT' || ep.method === 'PATCH' || ep.method === 'DELETE')) {
          mismatch = `"${ep.method}" on a read-style path ("${s.canonical}")`;
        } else if (CREATE_VERBS.has(verb) && (ep.method === 'GET' || ep.method === 'DELETE')) {
          mismatch = `"${ep.method}" on a create-style path ("${s.canonical}")`;
        } else if (DELETE_VERBS.has(verb) && (ep.method === 'GET' || ep.method === 'POST')) {
          mismatch = `"${ep.method}" on a delete-style path ("${s.canonical}")`;
        }
        if (mismatch) {
          push(violations, {
            rule: 'method-action-mismatch',
            severity: RULES['method-action-mismatch'].severity,
            line: ep.line,
            method: ep.method,
            path: ep.path,
            segment: s.canonical,
            message: `${mismatch} — the HTTP method contradicts the action word in the path.`,
            fix: `Match the method to intent: use GET to read, POST to create, DELETE to remove — and drop the verb from the path.`
          });
        }
      });
    }

    // Rule: crud-over-query — verb in path + id passed as query param.
    if (ep.queryString) {
      const hasIdParam = /(^|&)\s*(id|.*Id|.*_id)\s*=/.test(ep.queryString);
      const verbSeg = ep.segInfos.find((s) => {
        if (s.isParam) return false;
        const first = s.canonical.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .split(/[-_ ]/)[0].toLowerCase();
        return ACTION_VERBS.has(first);
      });
      if (hasIdParam && verbSeg) {
        push(violations, {
          rule: 'crud-over-query',
          severity: RULES['crud-over-query'].severity,
          line: ep.line,
          method: ep.method,
          path: ep.path,
          segment: verbSeg.canonical,
          message: `CRUD-over-query smell: "${ep.rawPath}?${ep.queryString}" passes an id in the query string instead of the path.`,
          fix: `Use a path parameter: /${ep.segments.filter((x) => x !== verbSeg.canonical).join('/') || 'resource'}/{id}`
        });
      }
    }

    // Rule: file-extension in path
    const lastSeg = ep.segments[ep.segments.length - 1];
    if (lastSeg && /\.(json|xml|html?|csv|txt|php|asp|aspx|jsp)$/i.test(lastSeg)) {
      const ext = lastSeg.match(/\.([a-z]+)$/i)[0];
      push(violations, {
        rule: 'file-extension',
        severity: RULES['file-extension'].severity,
        line: ep.line,
        method: ep.method,
        path: ep.path,
        segment: lastSeg,
        message: `"${lastSeg}" carries a file extension ("${ext}"). Use the Accept header for content negotiation instead of ".json" in the URL.`,
        fix: pathWith(ep.segments, ep.segments.length - 1, lastSeg.replace(/\.[a-z]+$/i, ''))
      });
    }

    // Rule: deep-nesting — count resource levels (non-param segments after
    // the optional version prefix).
    let depthSegs = ep.segInfos.filter((s) => !s.isParam &&
      !/^v\d+$/.test(s.canonical));
    if (depthSegs.length > maxDepth) {
      push(violations, {
        rule: 'deep-nesting',
        severity: RULES['deep-nesting'].severity,
        line: ep.line,
        method: ep.method,
        path: ep.path,
        segment: null,
        message: `Path nests ${depthSegs.length} resource levels (${depthSegs.map((s) => s.canonical).join(' → ')}); deeper than ${maxDepth} is hard to consume. Consider flattening or linking sub-resources.`,
        fix: `Expose the deepest resource at its own top-level route (e.g. /${depthSegs[depthSegs.length - 1].canonical}/{id}).`
      });
    }

    // Rule: uppercase / mixed-case per segment vs dominant style
    ep.segInfos.forEach((s, idx) => {
      if (s.isParam) return;
      const style = classifyCase(s.canonical);
      if (style === 'numeric' || style === 'param') return;
      if (style === 'upper') {
        push(violations, {
          rule: 'uppercase-segment',
          severity: RULES['uppercase-segment'].severity,
          line: ep.line,
          method: ep.method,
          path: ep.path,
          segment: s.canonical,
          message: `"${s.canonical}" is uppercase. Path segments should be lowercase.`,
          fix: pathWith(ep.segments, idx, s.canonical.toLowerCase())
        });
        return;
      }
      // Flag deviation from dominant style, and always flag camel/snake/pascal
      // when a cleaner style dominates or when it's not a clean style itself.
      const deviates = dominant && style !== dominant &&
        style !== 'lower'; // a plain lowercase word fits any lower/kebab scheme
      const inherentlyDiscouraged = (style === 'camel' || style === 'snake' ||
        style === 'pascal' || style === 'mixed');
      if (inherentlyDiscouraged && (deviates || !CLEAN_STYLES.has(dominant))) {
        const suggestion = s.canonical
          .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
          .replace(/_/g, '-')
          .toLowerCase();
        push(violations, {
          rule: 'mixed-casing',
          severity: RULES['mixed-casing'].severity,
          line: ep.line,
          method: ep.method,
          path: ep.path,
          segment: s.canonical,
          message: `"${s.canonical}" uses ${style} case${dominant && CLEAN_STYLES.has(dominant) ? `, but the API mostly uses ${dominant} case` : ''}. Prefer lowercase kebab-case for readability and consistency.`,
          fix: pathWith(ep.segments, idx, suggestion)
        });
      }
    });

    // Rule: version-prefix inconsistency
    if (versionMixed && ep.segments.length > 0 && !/^v\d+$/.test(ep.segments[0])) {
      push(violations, {
        rule: 'version-prefix',
        severity: RULES['version-prefix'].severity,
        line: ep.line,
        method: ep.method,
        path: ep.path,
        segment: null,
        message: `This route has no version prefix, but other routes are versioned (e.g. /v1/…). Version every route or none.`,
        fix: `/v1${ep.path}`
      });
    }

    // Rule: trailing-slash inconsistency
    if (trailingMixed && ep.path !== '/' && ep.hadTrailingSlash) {
      push(violations, {
        rule: 'trailing-slash',
        severity: RULES['trailing-slash'].severity,
        line: ep.line,
        method: ep.method,
        path: ep.path,
        segment: null,
        message: `Trailing slash used here, but other routes omit it. Pick one convention across the API.`,
        fix: ep.path
      });
    }
  }

  // Rule: inconsistent-pluralization (cross-endpoint, per lemma).
  for (const [lemma, rec] of lemmaUsage.entries()) {
    if (rec.plural > 0 && rec.singular > 0) {
      // Collection routes should be plural; flag the singular usages.
      const dominantForm = rec.plural >= rec.singular ? 'plural' : 'singular';
      for (const ep of endpoints) {
        ep.segInfos.forEach((s, idx) => {
          if (s.isParam) return;
          if (lemmaOf(s.canonical) !== lemma) return;
          if (!isCollectionSegment(ep, idx)) return;
          const thisPlural = isPlural(s.canonical);
          const deviant = dominantForm === 'plural' ? !thisPlural : thisPlural;
          if (deviant) {
            const suggestion = dominantForm === 'plural'
              ? pluralize(s.canonical)
              : s.canonical; // rarely singular-dominant
            push(violations, {
              rule: 'inconsistent-pluralization',
              severity: RULES['inconsistent-pluralization'].severity,
              line: ep.line,
              method: ep.method,
              path: ep.path,
              segment: s.canonical,
              message: `"${s.canonical}" is ${thisPlural ? 'plural' : 'singular'}, but this collection ("${lemma}") is mostly ${dominantForm} elsewhere. Use plural nouns for collections consistently.`,
              fix: pathWith(ep.segments, idx, suggestion)
            });
          }
        });
      }
    }
  }

  // Stable ordering: by line, then by rule severity weight desc.
  const sevRank = { error: 0, warning: 1, info: 2 };
  violations.sort((a, b) => {
    if (a.line !== b.line) return a.line - b.line;
    return sevRank[a.severity] - sevRank[b.severity];
  });

  return violations;
}

// -------------------------------------------------------------------------
// Scoring
// -------------------------------------------------------------------------

export function scoreOf(violations, endpointCount) {
  let deduction = 0;
  for (const v of violations) {
    deduction += SEVERITY_WEIGHTS[v.severity] || 0;
  }
  // Normalize a little by endpoint count so one bad route in a big API
  // doesn't tank the score to zero, but keep it meaningful for small sets.
  const denom = Math.max(1, endpointCount);
  const perEndpointPenalty = deduction / denom;
  // Blend absolute and per-endpoint so both tiny and large inputs behave.
  let raw = 100 - Math.min(100, deduction * 0.6 + perEndpointPenalty * 4);
  raw = Math.max(0, Math.round(raw));
  return raw;
}

export function gradeOf(score) {
  if (score >= 97) return 'A+';
  if (score >= 93) return 'A';
  if (score >= 90) return 'A-';
  if (score >= 87) return 'B+';
  if (score >= 83) return 'B';
  if (score >= 80) return 'B-';
  if (score >= 77) return 'C+';
  if (score >= 73) return 'C';
  if (score >= 70) return 'C-';
  if (score >= 60) return 'D';
  return 'F';
}

// -------------------------------------------------------------------------
// Full report
// -------------------------------------------------------------------------

export function lint(text, options = {}) {
  const { endpoints, parseErrors, source } = parseInput(text);
  const violations = lintEndpoints(endpoints, options);

  const byRule = {};
  for (const v of violations) {
    if (!byRule[v.rule]) {
      byRule[v.rule] = {
        rule: v.rule,
        severity: v.severity,
        title: RULES[v.rule]?.title || v.rule,
        count: 0
      };
    }
    byRule[v.rule].count++;
  }

  const counts = { error: 0, warning: 0, info: 0 };
  for (const v of violations) counts[v.severity] = (counts[v.severity] || 0) + 1;

  const score = scoreOf(violations, endpoints.length);
  const grade = gradeOf(score);

  return {
    source,
    endpointCount: endpoints.length,
    endpoints,
    violations,
    parseErrors,
    counts,
    byRule: Object.values(byRule).sort((a, b) => b.count - a.count),
    score,
    grade
  };
}

// -------------------------------------------------------------------------
// Markdown export
// -------------------------------------------------------------------------

export function toMarkdown(report) {
  const lines = [];
  lines.push('# RESTLint report');
  lines.push('');
  lines.push(`**Score:** ${report.score}/100 (${report.grade})  `);
  lines.push(`**Endpoints analyzed:** ${report.endpointCount}  `);
  lines.push(`**Violations:** ${report.violations.length} ` +
    `(${report.counts.error} error, ${report.counts.warning} warning, ${report.counts.info} info)`);
  lines.push('');

  if (report.parseErrors.length) {
    lines.push('## Parse errors');
    lines.push('');
    for (const e of report.parseErrors) {
      lines.push(`- Line ${e.line}: ${e.message}`);
    }
    lines.push('');
  }

  if (report.violations.length === 0) {
    lines.push('No violations found. Clean, consistent API.');
    lines.push('');
    return lines.join('\n');
  }

  lines.push('## Violations');
  lines.push('');
  lines.push('| Line | Severity | Rule | Endpoint | Issue | Suggested fix |');
  lines.push('| ---- | -------- | ---- | -------- | ----- | ------------- |');
  for (const v of report.violations) {
    const ep = `${v.method ? v.method + ' ' : ''}${v.path}`;
    const md = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${v.line} | ${v.severity} | ${v.rule} | \`${md(ep)}\` | ${md(v.message)} | \`${md(v.fix)}\` |`);
  }
  lines.push('');

  lines.push('## By rule');
  lines.push('');
  for (const r of report.byRule) {
    lines.push(`- **${r.title}** (${r.severity}): ${r.count}`);
  }
  lines.push('');
  lines.push('_Generated by RESTLint — https://dukotah.github.io/restlint/_');
  return lines.join('\n');
}
