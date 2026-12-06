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
