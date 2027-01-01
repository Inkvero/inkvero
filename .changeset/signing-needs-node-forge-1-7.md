---
'@inkvero/pdf-editor': patch
---

Signing now needs node-forge 1.7.0 or later (it is installed with the editor; a project that pins an older copy must update it). Signing files with a malformed key or certificate are now refused with an error instead of being used; a key with a prime of 0 no longer blocks the page. Signing with a valid certificate file works as before.
