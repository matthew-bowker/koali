import { icon } from '../utils/icons.js';
import { uuid } from '../utils/uuid.js';

const TYPE_MAP = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.doc': 'doc',
  '.txt': 'text',
  '.vtt': 'transcript-vtt',
  '.srt': 'transcript-srt',
  '.json': 'transcript-zoom-json'
};

const ICON_MAP = {
  'pdf': 'file-text',
  'docx': 'file-text',
  'doc': 'file-text',
  'text': 'file',
  'transcript-vtt': 'mic',
  'transcript-srt': 'mic',
  'transcript-zoom-json': 'mic',
  'transcript-teams-docx': 'mic',
  'transcript-refi': 'mic'
};

export function detectSourceType(filename) {
  const ext = '.' + filename.split('.').pop().toLowerCase();
  return TYPE_MAP[ext] || 'text';
}

export function getSourceIcon(type) {
  return icon(ICON_MAP[type] || 'file-text', { size: 15 });
}

export function createSourceEntry(filename, originalName, type, userId, extra = {}) {
  return {
    id: uuid(),
    filename,
    originalName: originalName || filename,
    title: originalName || filename,
    type,
    imported: new Date().toISOString(),
    importedBy: userId,
    size: extra.size || 0,
    pageCount: extra.pageCount || null,
    duration: extra.duration || null,
    speakers: extra.speakers || [],
    attributes: extra.attributes || {}
  };
}

export function isTranscriptType(type) {
  return type.startsWith('transcript-');
}
