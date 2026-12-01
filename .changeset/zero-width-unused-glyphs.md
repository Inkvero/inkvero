---
"@inkvero/pdf-editor": patch
---

Find and replace no longer draws new letters on top of each other in non-embedded fonts whose `/Widths` gives 0 to the codes a document never uses (Word's Times New Roman, for one). Rewrite text and text set in the document's font in the downloaded file (Cover, Edit text) now give such letters their standard width and write it into the font's `/Widths`, so every viewer advances them correctly and the new words can be found and extracted.
