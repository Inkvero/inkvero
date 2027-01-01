---
'@inkvero/pdf-editor': patch
---

Signing now needs node-forge 1.7.0 or later (it is installed with the editor; a project that pins an older copy must update it). That version refuses RSA private keys that are malformed (a modulus that is not the product of the two primes, a prime of more than 8192 bits) and certificates with extra or malformed parts, so a crafted certificate file can no longer block the page while it is read or used to sign; such a file is refused with an error instead. Signing with a valid certificate file works as before.
