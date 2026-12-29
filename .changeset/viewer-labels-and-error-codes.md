---
"@inkvero/pdf-viewer": minor
"@inkvero/pdf-editor": minor
---

Add a `labels` prop: every text the viewer shows or speaks (visible text, tooltips, placeholders, accessible names, announcements, the loading, empty, status and error texts) can now be given by the host, for example in another language. Texts with a number or a name are functions with named arguments. A missing or unusable label shows the English default, so without the prop the viewer shows and announces exactly what it did before. The type `ViewerLabels` (every key) and the English `defaultViewerLabels` are exported. The editor's texts stay English only for now.

`onError` now receives a `ViewerError`: an `Error` with a stable `code` (`LOAD_FAILED`, `INVALID_PDF`, `PASSWORD_REQUIRED`, `PRINT_BLOCKED`, `RENDER_FAILED`), `details` with closed values only (`status`, `page`, `reason`), and the original thrown value in `cause`. Its `message` is the text the labels give, so without labels it is the same message as before, and its `name` is still `"Error"`. `ViewerError` and `ViewerErrorCode` are exported. What an existing `onError` handler can notice:

- `onError` is now also called when the user cancels the password prompt (`PASSWORD_REQUIRED`), so a host that shows every error will show one then.
- `onError` is now also called, once per page and document, when a page cannot be drawn (`RENDER_FAILED`); the page stays blank as before.
- Any error thrown while loading used to reach `onError` as it was thrown (a network failure, for example, as the browser's own `TypeError`); it is now a `ViewerError` named `"Error"` with the same message, and the original error is its `cause`.
- `Object.keys(error)` and `JSON.stringify(error)` now show `code` and `details`, and `error.cause` is set where something was thrown.
- In the editor, errors from reading a file and from printing now carry an enumerable `code` (`http`, `input`, `print-not-loaded` or `print-blocked`), and `status` for a failed download, visible in its `onError`.
