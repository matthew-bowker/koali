# REFI-QDA implementation notes

These notes are for Koali maintainers. They record what the REFI-QDA standard says, the points where it is ambiguous, and which choice Koali made in each case. The sources are the REFI-QDA 1.5 standard PDF (published in openqda/refi-tools), the XSDs in this folder, and QualCoder's `refi.py`.

## What the standard settles

**Namespaces.** Both 1.0 and 1.5 use the same namespaces: `urn:QDA-XML:project:1.0` and `urn:QDA-XML:codebook:1.0`.

**.qdpx layout** (§8.1). A .qdpx is a zip file containing:
- `project.qde` at the root;
- a flat folder named `sources/`, all lowercase. ATLAS.ti rejects other capitalisations.

**Internal paths.** Sources inside the package are referenced as `internal://<file>`. Files outside it use `relative://` (resolved against `Project@basePath`) or `absolute://`.

**Plain text** (§9.1.2):
- encoded as UTF-8;
- stored with a `.txt` extension;
- written with no BOM. QualCoder dropped its BOM after it broke other importers.

**DOCX sources** (§9.1.3). A DOCX is the styled form. Any selections must be made on its accompanying plain-text representation.

**Text selection positions** (§10.2). Positions count Unicode **code points**, and the first one is 0.

**PDF selections** (§10.3). There are two kinds:
- Text selections go in the PDF's `Representation` (the text file), and work like ordinary text selections.
- Area selections use `PDFSelection`: a page number plus X/Y in PDF points, measured from the bottom-left of the media box.

**Codebook (.qdc).** The root is `CodeBook` and contains `Codes`, optionally followed by `Sets`. A codebook Set's `MemberCode` uses a **`guid`** attribute. The project schema's `MemberCode` uses `targetGUID` instead.

## Where the standard is ambiguous, and Koali's choice

**End position.**
- The standard says selections are "defined by the first and the last character", which suggests the end is inclusive.
- QualCoder reads `text[start:end]` (end-exclusive), and so does Koali.
- To switch, change `END_EXCLUSIVE` in `app/js/text/positions.js`.

**Line endings.**
- Koali writes LF and counts positions on LF text, as QualCoder does.
- QualCoder can optionally write CRLF for MAXQDA while leaving the positions unchanged. Koali offers the same export option.

**Notes on coded text.**
- On export, Koali puts the `NoteRef` on the `PlainTextSelection`, which is where QualCoder reads annotations.
- On import, Koali accepts a `NoteRef` on either the selection or the `Coding`. It also accepts a selection's `Description` (QualCoder's coding memo).

**GUIDs from other tools.**
- Real files contain IDs that aren't UUIDs; for example, openqda's sample codebook uses `c15`.
- The importer keeps valid UUIDs, lowercased and without braces.
- It maps anything else to a deterministic UUIDv5, consistently across every reference.

## Robustness rules (from the December 2026 edge-case review)

**Exported files are always schema-valid.**
- Optional values that are invalid are left out: colours, link directions, dates outside years 1–9999, references to unknown users, and typed variable values that don't parse.
- Required names that are blank get a neutral fallback.
- Only structural problems fail the export with an integrity error: dangling code, note or variable references, impossible positions, and duplicate GUIDs that survive de-duplication.

**Messy data doesn't stop an export.**
- When ids are duplicated, the first object keeps the id and later ones get stable derived GUIDs.
- Collections that aren't arrays are treated as empty.
- Problems are reported in plain language.

**A leading U+FEFF becomes U+2060.** A word joiner has the same length and meaning. Otherwise any reader would strip it from the start of a `.txt` as a byte-order mark and shift every position by one.

**DOCX HTML keeps only safe attributes:** `data:image` sources, `alt`, and table spans. Links lose their `href`.

**Imports are untrusted:**
- A file with a DOCTYPE or ENTITY declaration is refused.
- Zip limits are 256 MB per entry and 512 MB in total.
- Audio and video are skipped by default.
- macOS `._*` files and `__MACOSX/` are ignored.
- `internal://` references can't climb out of the package (`..`) or be absolute.
- Entry names stored as UTF-8 without the UTF-8 flag, names with backslash separators, and `%`-encoded references are all resolved.
- UTF-16 text with a BOM is accepted.
- Every extracted file's CRC-32 is verified against the archive's directory.
- Password-protected archives and unsupported compression methods (for example bzip2) are refused with a clear message.
- An entry claiming an implausible compression ratio (over 200:1 above 16 MB) is refused before it is decompressed.
- Archives with data in front (self-extractors) or a comment containing a fake end marker are read correctly.

**Transcript text reads back exactly.** Koali writes each cue as `[hh:mm:ss] Speaker: text`.
- A colon inside a speaker name is written as U+2236 (`∶`). This keeps the length and means the label always ends at the first colon.
- If a cue has no speaker but its text starts like a label (`Question: …`), the line gets a visible `– ` marker so it isn't read back as a speaker.

**Code trees of any depth.** Serialising, parsing and mapping code trees no longer use recursion. The export caps nesting at 100 levels: deeper codes are kept at level 100, and the export reports this. Most XML readers refuse documents nested much deeper than that.

## Import (December 2026)

**Two entry points.**
- Home → *Import a project … (.qdpx)* creates a new project folder (`components/refi-import.js`).
- Settings → *Import Codebook (.qdc)* merges codes and themes into the open project. It also accepts a .qdpx and takes its codebook.

**Imported documents use the canonical text model.**
- Each document's manifest entry has `textModel: 'canonical'`, `textFile` (`sources/<id>.txt`) and, optionally, `renderFile` (`<id>.render.json`) and `originalFile` (the .docx/.pdf from the package).
- Segment offsets are UTF-16 offsets into the .txt, and `seg.text` is that exact slice.
- The viewer (`components/canonical-view.js`) renders so that the DOM text equals the .txt. Note markers are drawn by CSS (`.highlight-note-tag-css`), so they add no characters.
- Legacy documents keep the old path, whose stored offsets count the 📝 marker.
- Export reads canonical documents straight from their .txt, with no remapping.

**IDs are kept.** A REFI GUID becomes the Koali id, so re-exporting gives the same GUIDs. Duplicates get stable derived ids, and the report counts them.

**Positions.**
- Code points are converted to UTF-16, a BOM is dropped, and line endings become LF.
- When the .txt has CRLF, both readings are tried: positions counting CRLF as one character (QualCoder, Koali) or as two (NVivo for Windows). The reading whose selections fall on more word boundaries wins, and the report says so.
- Selections that start outside the text are dropped. Ones that run past the end are shortened, and reversed ones are reordered.
- Sync points in a `Transcript` are treated as boundaries.

**Mapping.**

| REFI-QDA | Koali |
|---|---|
| Selection with N codings | N segments sharing `selectionId` (one per code) |
| Coding on a whole source | Segment over the whole text |
| NoteRef on a selection or coding | Note linked to the segment; Koali shows one note per segment, so extra notes go to the document |
| Selection `Description` (QualCoder memo) | A "Coding memo" note |
| Set | Codes → theme; sources → document group (a mixed set becomes one of each); notes dropped |
| Case with one document | That document's attributes |
| Case with several documents | Document group |
| Case with no documents but the same name as exactly one document (NVivo's usual P1 ↔ "P1") | That document's attributes |
| Link between two notes | `linkedNotes` (both directions unless `OneWay`) |
| Other links | Dropped |
| Users | `project.users` (names shown via `utils/coders.js`) |
| Audio/video | Their transcripts become documents; the media and media codings are dropped |
| Pictures, PDF areas, graphs, codings inside notes | Dropped |

Everything dropped is counted in the report.

**Koali extras** (`koali/extras.json`, `koali/render/*`) are untrusted. They are used only after validation:
- render hints must describe the exact text;
- note HTML is sanitized and used only if its text matches the REFI plain text;
- types, members and queries are shape-checked.

**Line breaks across the project.** A document with clear evidence (a score difference of at least 4) picks its own CRLF reading. Documents with few passages or a tie follow the project's pooled score; a full tie goes to "CRLF = two" for NVivo for Windows and to LF otherwise. The report lists both kinds, but only where the reading actually moves a passage.

**Safety.**
- The file is read and converted fully in memory first.
- The project goes into an empty folder (OS junk files are ignored), or into a new uniquely named subfolder.
- `koali.json` is written last, and the project is then reopened from disk.
- Writes go through their own `KoaliStorage` bound to the new folder, so opening another project mid-import can't redirect them.
- The dialog is locked (`ui.modalLocked`) and the home buttons are disabled while saving.
- New folder names are compared NFC- and case-insensitively, as APFS does. A folder Koali "creates" must also turn out empty, or it moves on to the next "(n)".
- Originals are stored as `<id>.original.<ext>`, so a .txt original can't replace the document text.
- Document HTML (render hints) from a package is untrusted. `sanitizeHtmlForDisplay` escapes any stray `<` in text, and the canonical view rebuilds the HTML from an inert `DOMParser` document using allowed tags and attributes only.
- A GUID repeated thousands of times costs linear time, and text preparation uses no per-character arrays.
- The codebook merge only adds (existing codes and deleted ids are never touched), and Ctrl+Z undoes it.

**Real files checked:**
- NVivo 14/20 (Mac and Windows), MAXQDA 2020, ATLAS.ti 22, Quirkos 2.5, Koali.
- Both NVivo for Windows projects count CRLF as two characters; the detection handles this, leaving 0 of about 26,000 passage ends inside a word.
- NVivo for Mac drifts by a few characters around bullet lists in some documents, and Quirkos data often splits words. No global correction helps either, so they are imported as written. The report flags documents where more than 20% of passage ends fall inside words.
