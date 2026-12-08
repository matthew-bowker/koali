#!/usr/bin/env node
// Serialises fixture models and validates the output against the official
// REFI-QDA XSDs with xmllint. Exits non-zero on any failure.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toQde, toQdc } from '../app/js/refi/serialize.js';
import { richModel, codebookModel } from '../tests/fixtures/refi-models.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'koali-refi-'));
const cases = [
  ['project.qde (rich fixture)', 'project.qde', () => toQde(richModel()), 'Project.xsd'],
  ['project.qde (minimal)', 'minimal.qde', () => toQde({ name: 'Empty' }), 'Project.xsd'],
  ['codebook.qdc', 'codebook.qdc', () => toQdc(codebookModel()), 'Codebook.xsd'],
];
let failed = 0;
try {
  for (const [label, file, build, xsd] of cases) {
    const path = join(dir, file);
    writeFileSync(path, build(), 'utf8');
    try {
      execFileSync('xmllint', ['--noout', '--schema', join(root, 'spec/refi-qda', xsd), path], { stdio: 'pipe' });
      console.log(`ok   ${label}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${label}\n${String(e.stderr || e.message).trim()}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
