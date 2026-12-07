/**
 * Adding a document to a project: parse it once, turn it into the canonical
 * text Koali codes against, and save three files named by the document's id:
 *   sources/<id>.txt              the text (what positions count)
 *   sources/<id>.render.json      layout (transcript lines, pages, Word formatting)
 *   sources/<id>.original.<ext>   the file as it was imported
 * Then the document joins the project through an operation, so it syncs.
 */
import { detectSourceType } from '../models/source.js';
import { parseText } from '../parsers/text.js';
import { parseVTT } from '../parsers/vtt.js';
import { parseSRT } from '../parsers/srt.js';
import { parseZoomJSON } from '../parsers/zoom-json.js';
import { parseDOCX } from '../parsers/docx.js';
import { parsePDF } from '../parsers/pdf.js';
import { buildLegacyMapping } from './legacy-remap.js';
import { writePath, sha256 } from '../sync/fs.js';
import { uuid } from '../utils/uuid.js';

export const PARSERS = {
  'text': parseText,
  'transcript-vtt': parseVTT,
  'transcript-srt': parseSRT,
  'transcript-zoom-json': parseZoomJSON,
  'docx': parseDOCX,
  'transcript-teams-docx': parseDOCX,
  'pdf': parsePDF,
};

/** Canonical text and layout for a parsed document of a given type. */
export function buildCanonical(type, parsed) {
  const { text, render } = buildLegacyMapping(type, parsed);
  return { text, render };
}

/** Add one File to the open project. Returns the new document's id. */
export async function addDocument(session, file) {
  if (session.readOnly) throw new Error('This project is read-only here, so documents can\u2019t be added.');
  const type = detectSourceType(file.name);
  const parser = PARSERS[type];
  if (!parser) throw new Error(`Koali can\u2019t read this type of file (${file.name}).`);
  const parsed = await parser(file);
  const actualType = parsed.type || type; // e.g. a Word file that is a Teams transcript
  const { text, render } = buildCanonical(actualType, parsed);
  const id = uuid();
  const ext = (file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || 'bin').toLowerCase();
  const textFile = `${id}.txt`, renderFile = `${id}.render.json`, originalFile = `${id}.original.${ext}`;
  await writePath(session.root, `sources/${originalFile}`, new Uint8Array(await file.arrayBuffer()));
  await writePath(session.root, `sources/${renderFile}`, JSON.stringify(render));
  await writePath(session.root, `sources/${textFile}`, text);
  session.ops.createSource({
    id, title: file.name,
    info: {
      type: actualType, textFile, textSha: await sha256(text), renderFile, originalFile, originalName: file.name,
      size: file.size, pageCount: parsed.pageCount || parsed.pages?.length || null, speakers: parsed.speakers || [],
    },
  });
  return id;
}
