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

## Working together (December 2026)

A project folder can be shared through a cloud app (OneDrive, Dropbox, Google Drive) or a network drive. Several people can work in it at the same time or in turns. There is no server.

**One writer per file.**
- Every change goes through `sync/ops.js`.
- An op writes fields `[value, hlc, baseHlc]` into this device's journal, `koali/coders/<device>/head.json`. When the head grows past about 256 KB it becomes an immutable `sealed-n.json`.
- No device ever writes another device's file.
- Every parseable journal under `coders/` is merged, including cloud "conflicted copies". Merging only moves fields forward, so extra copies are harmless.

**Clocks.** An HLC is `ms:counter:device` and is compared as a string. A write gets a clock above the device's last write and above the value it replaces, so your edit always beats what you can see, even if a teammate's clock is fast. Baselines use `0000000000000:0000:baseline`.

**Merge** (`sync/store.js`).
- For each field, the highest clock wins.
- For `_i` (creation data), the lowest `_ic` wins.
- A loser that was concurrent (the winner's `baseHlc` is older than it) is kept as an alt; "Recent changes" offers it.

**Projection** (`sync/projection.js`).
- It produces the old state shapes.
- Codes: a code is hidden through a deleted ancestor; `mergedInto` retires a code and its passages show under the target; parent and merge cycles are broken by ignoring the newest edge.
- A passage's note badge is derived from `note.linkedTo` (the first note by creation clock).
- `seg.text` is sliced from the `.txt`, not stored.
- Identities joined with `sameAs` are shown as one coder.
- Views on top: independent coding (non-leads see their own passages and the notes on them) and "Show coding from".

**Undo** (`sync/undo.js`).
- Undo writes the before-values with fresh clocks.
- It skips any field whose clock changed since (a teammate edited it).
- It refuses to undo the creation of a code or document that others have used.

**Session** (`sync/session.js`).
- Your ops apply at once.
- Teammates' changes, polled every 3 s visible and 15 s hidden, wait while you have a live text selection in the document, a drag, a menu or a dialog open. A selection you've let go of (`ui.selectedText` left over) doesn't hold them back; it's dropped when you click in the text or open another document, and number keys only code a live selection.
- A save that keeps failing, or checks for changes that keep failing, show a banner (not just the status dot); so does a read-only tab. A save already in progress is followed by another if you changed something meanwhile, including when closing.
- Flushing:
  - happens every 5 s, on Ctrl+S and when the tab is hidden; `beforeunload` asks first;
  - before writing, the head is re-read: another session's `writer` nonce (or a head that can't be read) means two machines share this device id, and this session forks to a new id, which this browser then keeps;
  - sealing writes the snapshot as `sealed-<n>.json` (numbered past any part already there) and keeps in the head only what was written meanwhile;
  - the head is mirrored to IndexedDB with the folder handle. If the folder's copy is missing or older, Koali asks before putting it back (a version-history restore may be deliberate).
- Web Lock `koali:<projectId>:<device>`: a second tab is read-only and reloads from the folder when it gets the lock. Operations there return null; dialogs that save stay open and say why, so nothing typed is lost.
- Presence heartbeat: every 30 s.

**Folder.**
- `koali/format.json` is the commit marker and is written last. It lists the baseline and texts (size and sha); a missing or short file, or any baseline that doesn't parse, shows "Still syncing". So does a `format.json` that's there but incomplete, and old files next to a `migrated.json` less than 10 minutes old (an update whose `format.json` hasn't arrived): never "convert again".
- Every file read from the folder is type-checked field by field (`validField` in `sync/schema.js`); a wrong-typed value is set aside, never shown. Koali refuses to write one (`engine.write` throws). The projection skips, and counts, any entity it still can't show.
- Documents: `sources/<id>.txt` (with sha recorded in `_i.textSha`), `.render.json`, `.original.<ext>`.

**Updating version-1 projects** (`project/convert.js`) runs in this order:
1. read the old files as bytes;
2. dry run (`convertLegacyProject`) with a report;
3. a claim in `koali/converting/<device>.json`: stop if `format.json` exists, a claim is marked `done`, or someone else's claim is fresh (within 10 minutes either way, for clocks that are off); otherwise write ours, wait 5 s, and the earliest claim wins;
4. a byte-exact zip in `legacy-backup/` (read back and checked);
5. texts plus `koali/baseline/conversion-<device>.json` (one per device, so two updates that raced anyway merge instead of overwriting each other), verified field by field against what was meant and against the dry run's passage texts;
6. stop if the old files changed meanwhile;
7. `migrated.json`, then `format.json` (refused if one has appeared meanwhile), then our claim is marked `done`, then the old files are deleted (`koali.json` first): any that changed since the backup are first zipped as `-late` (read back), so an old tab's last-moment save is kept.

Before any of this, files that are there but aren't readable JSON (half-synced) stop the update, and so does a document whose original can't be read right now. A document whose original is truly missing gets an empty text with `textMissing` and no `textSha`; its passages are kept as unplaced, and the viewer offers to rebuild the text once the file is back.

Old files that reappear later are deleted if identical to the backup, otherwise zipped as `-late`.

**Identity.**
- `koali-device` and `koali-identity:<projectId>` live in localStorage (namespaced in tests through the iframe name).
- A browser new to a project with coders asks "Which of these is you?" (it can't be clicked away). Settings → Coders has "Change who I am in this project", and each joined identity ("Same person as") has "Separate".
- In independent coding, non-leads see only their own passages everywhere, including Needs checking, coder counts and Recent changes (notes on others' passages are left out; codes can only be restored by the lead).

**Tests.**
- `tests/sync.test.js`: unit tests.
- `tests/sync-cloud.test.js`: three replicas with late, reordered, half-written and conflicted-copy delivery must converge (stress-checked over 40 seeds).
- `tests/convert.test.js`.
- `tests/review-*.test.js`: regressions from the adversarial reviews (sealing, forks, undo/redo, cycles, conversion races, torn files, independent-coding leaks, CSV formulas).
- `tests/browser/together.html`: two app instances on one folder, 43 checks.
- `tests/browser/convert.html`.

## Themagic: the theme map (December 2026)

A map tab where codes hang on strings from theme bubbles (`app/js/themagic/`). The design came out of an adversarial review; the points that matter for the data:

**Fields** (additive: older Koali keeps them and ignores them; no schema bump).
- `pos` on `theme:` and `code:` entities: `{x, y, f?}`, whole numbers (`validField`: finite, |v| ≤ 1e6, `f` a string ≤ 64).
  - A top-level theme and a loose code (no themes) are absolute (no `f`).
  - A subtheme is relative to its parent's centre, `f: 't:<parentId>'`.
  - A code with themes is relative to the middle of its live themes, `f: 'c:' + fnv1a(sorted theme ids)`.
  - If `f` no longer matches (tied or untied elsewhere, re-parented, a theme deleted), the item is placed automatically. So dragging a theme writes one field and its family follows on every computer, and a stale view can't overwrite a teammate's layout.
- `apos` on the same entities, same shape: where Koali placed something itself (never a person). Any `pos` beats it, whatever the clocks, so housekeeping can't overwrite a place a teammate chose. One exception, the **nudge**: when a drop pushes a neighbouring chip out of the way, the chip's new place is an `apos` with `over` set to the clock of the `pos` it moved (and in the same frame). It's used only while that `pos` is unchanged, so a teammate placing the chip meanwhile (or later) wins. When someone places a nudged chip on purpose, the nudged place is first saved as its `pos`, so undo comes back to where it was shown and a place equal to the old one still counts. That write joins the undo step that made the nudge (`history.adopt`), so undoing that step puts the chip back where it started.
- `parentId` on `theme:` (the existing string field): subthemes. The projection keeps only live parents (a missing or deleted parent means top level, as older Koali shows it) and breaks loops by the newest edge. Themes gain `childIds`, `depth` and `allCodeIds` (own plus subthemes' codes).
  - The hidden link of a broken loop is still stored, so a change that breaks the loop (a new parent, a deletion, an undo or redo, a restore) would bring it back. Before any such write, `ops.guardLoops` works out from the stored edges (not the view, which can lag while a dialog is open) which hidden links the write would bring back, plus the hidden links of themes it deletes, and switches them off: `parentOff` on the theme = the clock of the `parentId` it hides, in a record of its own outside undo. The projection ignores a `parentId` while `parentOff` equals its clock, so a teammate re-nesting the theme meanwhile still wins. Giving such a theme a new parent first turns the switched-off link into a plain "no parent" (outside undo), so undo brings back the top level that was shown. Undo and redo run the same check (`createHistory`'s `beforeWrite`).
  - Deleting a theme but keeping its subthemes moves them up a level and re-expresses their places in the new frame, so they stay where they were.
- The projection's `themeMap` part (`{themes, codes}`: each item's `pos`, or a standing nudge; `{autoThemes, autoCodes}`: its `apos`) goes to state on its own path, so moving things never redraws the Themes list. `latest()` ignores `pos`, `apos` and `parentOff`, so moving something doesn't change "modified".

**Automatic placement** (`themagic/placement.js`) is the same on every computer and writes nothing: sizes come from names and membership counts only (no font measuring, no per-person passage counts), angles from our own sine, loops in a fixed order. Before any gesture is saved, everything on the map that Koali placed automatically (including what the gesture itself is about to write) is written as `apos` in a record of their own that isn't an undo step (`editMap({ moves: [{ auto: true, … }], noUndo: true })`), once per item: so nothing anyone didn't touch moves, and undo always has a place to put things back. Themes made from a menu, the toolbar or the keyboard look for a clear spot (`clearSpot`; a subtheme on rings round its parent), never on top of another bubble.

**One operation per gesture**: `ops.editMap({ moves, ties, unties, parents, creates, deletes, label, noUndo })`, one record and one undo step, checked against the current view; parts that no longer apply (a theme a teammate just deleted, a loop) are dropped and reported, never written.

**Membership only changes on purpose** (`themagic/rules.js`): a code ties on only to the theme under the pointer, keeping its other themes; dragging never unties a string, however far (that's done by right-clicking the string or the code, or the details panel); Alt/Option on a theme moves the code there (untying the others; Shift only ever selects); a group of selected codes joins a theme only when let go strictly inside its bubble (`groupDrop`); a move under 20 px never changes membership (property-tested); nesting needs a 0.42 s rest inside the other bubble, and dragging never un-nests a subtheme (Move to top level, or "Part of", does).

**Automatic placement and Arrange** (`placement.js`): each top-level theme family (its own codes in rings, its subthemes hanging below) is a disc. On a fresh map, or with Arrange, families start next to the family they share most codes with and then settle together: related ones pull in until their cores nearly meet (their own codes go round the far side, leaving the near side to the codes they share), nothing overlaps, and a pull to the middle that is four times stronger up and down makes the map wide. Once any theme has been placed, a new one just goes next to its relatives and nothing else moves.

**Selection, group moves and collapsing** (view state, never saved): a plain click selects and inspects; Shift/⌘-click toggles; Shift-drag (or the Select tool) lassos. Commands on an item act on the whole selection when it's part of one (Finder's rule). Only items on screen can be selected. A group move is one `editMap`: `groupPlaces` puts each member where it was shown plus the offset (subthemes and codes on strings follow their themes), selected chips never rest in a bubble they aren't on, bubbles are pushed per moved family, codes are written only where their themes wouldn't carry them, nudges are `apos` + `over`, and every automatically placed code is frozen first. Members a teammate changed since the pickup (their `pos` clock, parent or frame) are left where the teammate put them. Collapsed themes live in this browser's storage per project (`hiddenBy`): placement and everything written ignore them.

**Teammates' changes during a drag**: `session.hold()` keeps them back (released on drop, cancel, blur, tab switch, or after 15 s); at the drop, `session.refreshNow()` brings in anything waiting before the drop is decided. Undo/redo are ignored mid-drag.

**Export.** Sets keep plain names and their own (direct) codes. Koali's extras record each theme set's `parent` (set GUID) and `pos`, and `map.codes` (code GUID → position), all absolute; import turns them back into relative positions under the new ids. The map is also written as a `<Graph name="Thematic map">` after `<Sets>`: an Oval vertex per theme (`representedGUID` = its set) and a RoundedRectangle per code on the map, `firstX/firstY` = top-left and `secondX/secondY` = bottom-right (y down, shifted to be non-negative), an Associative edge per string and a OneWay edge per branch. GUIDs are v5 from Koali ids. On re-import Koali's own graph isn't reported as a diagram left behind; other programs' graphs still are.

**Tests.** `tests/themagic-engine.test.js` (geometry, camera, model, placement, rules incl. the 20 px property test, motion), `tests/themagic-data.test.js` (fields, projection, `editMap`, undo, holds; older Koali checked against `tests/fixtures/old-koali/`, main's schema and projection), map round trip in `tests/refi-import.test.js`, the graph validated by `npm run validate`, the adversarial reviews' regressions in `tests/review-themagic.test.js` and `tests/review-themagic-2.test.js`, and `tests/browser/themagic.html` driving the real app with pointer events, touch and the keyboard (117 checks, including two computers and a 300-code map). Each regression test was checked to fail on the code before its fix.
