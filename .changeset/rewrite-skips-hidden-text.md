---
"@inkvero/pdf-editor": patch
---

Rewrite text no longer reports replacements in hidden text (text render modes 3 and 7, such as the searchable text layer of a scanned page) as if the page had changed. Such matches are left unchanged and listed as skipped, with a note that Cover changes what the page shows.
