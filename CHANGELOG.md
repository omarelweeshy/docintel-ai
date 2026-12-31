# Changelog

Changes that matter to someone running or reading this project. Dates are when the work was done.

## Unreleased (31 December 2026)

### Fixed

- **Text missing from Word files.** Text in content controls (form fields, cover pages), tables
  inside table cells, text boxes and tracked insertions was never indexed, so questions about it
  got "I could not find this". It is now read in the API and in the browser demo. Text removed in
  tracked changes and empty form fields stay out. Parsed output is unchanged for every document in
  the evaluation set.
- **A failed reindex took a working document out of search.** It now stays ready on its earlier
  index, and the job says what went wrong.
- **Two workers on one document.** Reading a long scan outlived the job's lease, so a second worker
  started the same file, and a worker that had lost its lease could still record a result. The
  lease is now renewed in the background, and only its holder can change the job.
- **Any Arabic sentence counted as "supported".** The support check compared Latin letters only.
  It now works in any script, and a sentence with nothing to compare is no longer called supported.
- **Long documents timed out** in inline mode, because every passage went to the model in one
  request. They go in batches of 32.
- Documents left "processing" by a crash or restart are marked failed at the next start.
- The structure chunker cut off long paragraphs in scripts written without spaces.
- File names over 255 characters lost their extension and were refused.
- Web: deleting one conversation closed another that was open. A failed question had to be typed
  again. Downloading an uploaded file did nothing in the demo. An emptied last page stayed on
  screen. The app did not load when the browser blocked storage.

### Added

- Requests that change something are refused when they come from a page on another site.
- Messages that say what to do when Ollama is missing a model, times out or refuses a text.
- Enter sends a question and Shift+Enter starts a new line. The newest question scrolls into view.
- `reads_scans` in `/config`, so the upload page says whether scanned pages can be read.
- 404 and 405 answers use the same error shape as everything else.

### Changed

- Delete questions use the browser's own dialog: Escape cancels, and Cancel has the focus.
- On phones the documents table fits without scrolling sideways. No text is smaller than 12 px.
