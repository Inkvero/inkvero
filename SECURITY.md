# Security policy

Inkvero processes documents entirely in the browser, and several of its features exist to protect information: redaction, password protection and digital signatures. We take reports about them seriously.

## Reporting a vulnerability

**Please do not report security problems in public issues, discussions or pull requests.**

Report them privately through GitHub: go to the repository's [Security tab](https://github.com/Inkvero/inkvero/security) and choose **Report a vulnerability** ([direct link](https://github.com/Inkvero/inkvero/security/advisories/new)). This opens a private security advisory that only the maintainers can see.

Please include:

- the package (`@inkvero/pdf-viewer` or `@inkvero/pdf-editor`) and version, or the commit;
- the browser and operating system;
- what an attacker can achieve, and the steps to reproduce it;
- if possible, a PDF that demonstrates the problem (made for the purpose, not a real confidential document).

We will acknowledge the report within a few working days, keep you informed while we investigate, and credit you in the advisory once a fix is released, unless you prefer not to be named.

## Scope

Examples of what we consider a vulnerability:

- **Redaction**: content under an applied redaction box (text, image data, annotations, form values, metadata the documentation says is removed) can be recovered from the saved file in a way that [docs/known-limits.md](docs/known-limits.md#redaction) does not describe.
- **Password protection**: a file saved with *Download with password…* can be read without the password, or the encryption is weaker than documented (AES-256, revision 6).
- **Digital signatures**: a signed file can be changed without the *Signed* chip reporting that it no longer matches, or a signature Inkvero writes is malformed in a way that weakens it.
- **Local-only processing**: document content, passwords or keys are sent anywhere over the network, written to storage other than the documented recovery copies, or remain in storage after they are documented to be deleted.
- **Malicious PDFs**: a crafted PDF that runs script in the host page (cross-site scripting), escapes the documented behaviour of never running a document's own scripts, or reads data from the host page.

Not in scope (please open a normal issue instead):

- Limits that are already documented in [docs/known-limits.md](docs/known-limits.md), for example that signature checking does not establish the signer's identity, or that the width of redacted text can be inferred from the layout.
- A PDF that makes the viewer or editor slow or crash without any other effect (please do report it as a bug).
- Vulnerabilities in PDF.js, pdf-lib, tesseract.js or node-forge themselves: report those to their projects. Do tell us if Inkvero's use of them makes a problem exploitable.
- Problems in the app that embeds the components (its Content Security Policy, its hosting).

## Supported versions

Inkvero has not had its first release yet. Until 1.0, security fixes go into the latest published version only. After 1.0, the latest minor release of the current major version receives security fixes.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |
