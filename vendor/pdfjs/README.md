# PDF.js for local statement reading

Version: **5.6.205**, legacy browser distribution from `pdfjs-dist`.

- `pdf.mjs` and `pdf.worker.mjs` are unmodified upstream distribution files.
- License: Apache-2.0; see `LICENSE` in this directory.
- Upstream: https://github.com/mozilla/pdf.js
- The app loads these files from its own origin on demand. Statement bytes are passed to the local PDF worker; no statement upload endpoint is used.
- The reader disables dynamic code evaluation and only asks for document text. It does not render or execute links, forms, or embedded actions.
- These assets are cached when first requested, separately from the small startup shell.

When upgrading, verify text extraction and the worker on Safari/WebKit and run the statement import regression tests. Keep the core and worker versions identical.
