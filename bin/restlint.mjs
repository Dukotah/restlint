#!/usr/bin/env node
// RESTLint CLI — reads a file or stdin, lints REST endpoint naming,
// prints a report, exits 1 when any error-severity violation is found.
//
//   restlint endpoints.txt
//   cat endpoints.txt | restlint
//   restlint --format json endpoints.txt
//   restlint --format markdown < openapi.json
//
// Zero runtime dependencies. Reuses ../src/lint.js.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { lint, toMarkdown, RULES } from '../src/lint.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const HELP = `RESTLint — REST API endpoint naming convention linter

Usage:
  restlint [options] [file]
  cat endpoints.txt | restlint [options]

Options:
  --format <text|json|markdown>   Output format (default: text)
  --max-depth <n>                 Max resource nesting depth (default: 3)
  -h, --help                      Show this help
  -v, --version                   Show version

Input:
  A newline-separated list of endpoints (e.g. "GET /users/{id}/orders"),
  or an OpenAPI/Swagger JSON document (paths are auto-extracted).

Exit code:
  0  no error-severity violations
  1  at least one error-severity violation (use in CI)
`;

function parseArgs(argv) {
  const opts = { format: 'text', maxDepth: 3, file: null, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '--format') opts.format = argv[++i];
    else if (a.startsWith('--format=')) opts.format = a.slice('--format='.length);
    else if (a === '--max-depth') opts.maxDepth = parseInt(argv[++i], 10);
    else if (a.startsWith('--max-depth=')) opts.maxDepth = parseInt(a.slice('--max-depth='.length), 10);
    else if (a.startsWith('-')) { throw new Error(`Unknown option: ${a}`); }
    else opts.file = a;
  }
  return opts;
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function getVersion() {
  try {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../package.json'), 'utf8'));
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

// ANSI colors, disabled when not a TTY or NO_COLOR is set.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = {
  reset: useColor ? '\x1b[0m' : '',
  bold: useColor ? '\x1b[1m' : '',
  dim: useColor ? '\x1b[2m' : '',
  red: useColor ? '\x1b[31m' : '',
  yellow: useColor ? '\x1b[33m' : '',
  blue: useColor ? '\x1b[34m' : '',
  green: useColor ? '\x1b[32m' : '',
  cyan: useColor ? '\x1b[36m' : ''
};

function sevColor(sev) {
  if (sev === 'error') return c.red;
  if (sev === 'warning') return c.yellow;
  return c.blue;
}

function renderText(report) {
  const out = [];
  out.push(`${c.bold}RESTLint${c.reset} — ${report.endpointCount} endpoint(s) analyzed`);
  const gradeColor = report.score >= 80 ? c.green : report.score >= 60 ? c.yellow : c.red;
  out.push(`Score: ${gradeColor}${c.bold}${report.score}/100 (${report.grade})${c.reset}`);
  out.push('');

  if (report.parseErrors.length) {
    out.push(`${c.yellow}Parse notes:${c.reset}`);
    for (const e of report.parseErrors) {
      out.push(`  line ${e.line}: ${e.message}`);
    }
    out.push('');
  }

  if (report.violations.length === 0) {
    out.push(`${c.green}No violations found. Clean, consistent API.${c.reset}`);
    return out.join('\n');
  }

  out.push(`${c.bold}Violations (${report.violations.length}):${c.reset}`);
  for (const v of report.violations) {
    const sc = sevColor(v.severity);
    const ep = `${v.method ? v.method + ' ' : ''}${v.path}`;
    out.push('');
    out.push(`  ${sc}${c.bold}${v.severity.toUpperCase()}${c.reset} ${c.dim}[${v.rule}]${c.reset} ${c.cyan}${ep}${c.reset} ${c.dim}(line ${v.line})${c.reset}`);
    out.push(`    ${v.message}`);
    if (v.fix) out.push(`    ${c.dim}fix:${c.reset} ${v.fix}`);
  }

  out.push('');
  out.push(`${c.bold}Summary:${c.reset} ${c.red}${report.counts.error} error${c.reset}, ${c.yellow}${report.counts.warning} warning${c.reset}, ${c.blue}${report.counts.info} info${c.reset}`);
  return out.join('\n');
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(String(e.message) + '\n\n' + HELP);
    process.exit(2);
  }

  if (opts.help) { process.stdout.write(HELP); process.exit(0); }
  if (opts.version) { process.stdout.write(getVersion() + '\n'); process.exit(0); }

  if (!['text', 'json', 'markdown'].includes(opts.format)) {
    process.stderr.write(`Invalid --format "${opts.format}". Use text, json, or markdown.\n`);
    process.exit(2);
  }

  let input;
  if (opts.file) {
    try {
      input = readFileSync(opts.file, 'utf8');
    } catch (e) {
      process.stderr.write(`Cannot read file "${opts.file}": ${e.message}\n`);
      process.exit(2);
    }
  } else {
    input = readStdin();
  }

  if (!input || input.trim() === '') {
    process.stderr.write('No input. Provide a file path or pipe endpoints via stdin.\n\n' + HELP);
    process.exit(2);
  }

  const report = lint(input, { maxDepth: Number.isFinite(opts.maxDepth) ? opts.maxDepth : 3 });

  if (opts.format === 'json') {
    // Strip internal parse artifacts for a clean JSON contract.
    const clean = {
      score: report.score,
      grade: report.grade,
      endpointCount: report.endpointCount,
      counts: report.counts,
      violations: report.violations.map((v) => ({
        rule: v.rule, severity: v.severity, line: v.line,
        method: v.method, path: v.path, segment: v.segment,
        message: v.message, fix: v.fix
      })),
      byRule: report.byRule,
      parseErrors: report.parseErrors
    };
    process.stdout.write(JSON.stringify(clean, null, 2) + '\n');
  } else if (opts.format === 'markdown') {
    process.stdout.write(toMarkdown(report) + '\n');
  } else {
    process.stdout.write(renderText(report) + '\n');
  }

  process.exit(report.counts.error > 0 ? 1 : 0);
}

main();
