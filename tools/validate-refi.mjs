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
import { koaliToRefi } from '../app/js/refi/koali-mapping.js';

/** A Koali project with subthemes and a Themagic map, through the real export mapping. */
function mapProject() {
  const g = (n) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const { model } = koaliToRefi({
    project: { projectId: g(1), name: 'Map study' },
    codes: [{ id: g(10), name: 'Pay', color: '#E63946' }, { id: g(11), name: 'Rent' }, { id: g(12), name: 'Loose idea' }],
    themes: [{ id: g(20), name: 'Money worries', color: '#F59E0B', codeIds: [g(10)] }, { id: g(21), name: 'Debt', color: '#6366F1', codeIds: [g(11), g(10)], parentId: g(20) }],
    sources: [], notes: [], codings: {},
    map: { themes: { [g(20)]: { x: -300, y: -120 }, [g(21)]: { x: -60, y: 200 } }, codes: { [g(10)]: { x: -150, y: 40 }, [g(11)]: { x: 40, y: 320 }, [g(12)]: { x: 400, y: 0 } } },
  });
  if (!model.graphs?.length) throw new Error('no graph was made');
  return model;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'koali-refi-'));
const cases = [
  ['project.qde (rich fixture)', 'project.qde', () => toQde(richModel()), 'Project.xsd'],
  ['project.qde (minimal)', 'minimal.qde', () => toQde({ name: 'Empty' }), 'Project.xsd'],
  ['project.qde (subthemes and a Themagic map as a graph)', 'map.qde', () => toQde(mapProject()), 'Project.xsd'],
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
