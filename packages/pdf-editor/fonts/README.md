# Shipped fonts

Liberation Sans, Liberation Serif and Liberation Mono 2.1.5, each in Regular, Bold, Italic and Bold Italic.
They cover Latin (with Latin Extended), Greek and Cyrillic, and have the metrics of Arial, Times New Roman and
Courier New, the faces the editor shows for Helvetica, Times and Courier. `src/fonts.ts` registers them as web
fonts for the editor and embeds a subset of them in exported PDFs.

Licence: SIL Open Font License 1.1, see `LICENSE-Liberation.txt` (copied from the release unchanged).
"Liberation" is a Reserved Font Name: the files are used as released, not modified. Embedding a subset in a
document is permitted by the licence.

Source: <https://github.com/liberationfonts/liberation-fonts/releases/tag/2.1.5>, file
`liberation-fonts-ttf-2.1.5.tar.gz` (<https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz>,
SHA-256 `7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0`). The TTF files are taken from it as they are.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| LiberationSans-Regular.ttf | 410712 | 76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8 |
| LiberationSans-Bold.ttf | 414456 | 788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173 |
| LiberationSans-Italic.ttf | 415816 | e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0 |
| LiberationSans-BoldItalic.ttf | 408996 | 698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee |
| LiberationSerif-Regular.ttf | 393576 | 058ea80864aef09a23f45cbec2bb5400bc3dfbdea01c3f10538a21fcb497fb74 |
| LiberationSerif-Bold.ttf | 370096 | d754ba427cfe0bca54ae052384baa8f842da5bd6550ad4da024ac441e7a7d5ce |
| LiberationSerif-Italic.ttf | 375632 | 0e3dea9f8d613e006ccfa62201f33e265d19167bd0907725c3e145368b04fc2e |
| LiberationSerif-BoldItalic.ttf | 376772 | f17db8af71e24d2066b587546021d4f0b296be389512b658dec3c09affeb11a7 |
| LiberationMono-Regular.ttf | 319508 | f2b83c763e8afd21709333370bed4774337fae82267937e2b5aea7e2fbd922c1 |
| LiberationMono-Bold.ttf | 307996 | bd62a0672d0b9b6710b01df434c80ad54fa5f0835207eb7b17b7a761463067bb |
| LiberationMono-Italic.ttf | 281536 | 605c01c711b44480a7508d349dfbf3264e81fa43d69e61cfa7d10b86e764c4d1 |
| LiberationMono-BoldItalic.ttf | 284068 | 79451f3c09fe25116098853b7a2ca6e2436220ccc11af022979adbcf195be130 |

Total 4 359 164 bytes. The browser fetches a file only when some text uses that face and style.
