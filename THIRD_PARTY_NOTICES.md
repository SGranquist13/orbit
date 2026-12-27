# Third-party notices

Orbit itself is MIT licensed (see [LICENSE](LICENSE)). It bundles the following third-party works.

## Fonts

Both fonts are bundled through the `@fontsource-variable` npm packages and are licensed under the SIL Open Font License, Version 1.1 (full text below).

- **Inter**: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)
- **JetBrains Mono**: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

### SIL Open Font License, Version 1.1 (26 February 2007)

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.

## Native code and data

Short entries for what no package licence file covers, or what is easy to miss. "MIT" below means the text under [MIT License](#mit-license).

- **whisper.cpp and ggml** (speech to text), MIT: Copyright (c) 2023-2024 The ggml authors. Includes code from llamafile, MIT: Copyright 2024 Mozilla Foundation; and the YaRN algorithm, MIT: Copyright (c) 2023 Jeffrey Quesnelle and Bowen Peng.
- **whisper-rs** and **whisper-rs-sys** (Rust bindings): the Unlicense (public domain dedication).
- **SQLite** (compiled in through `libsqlite3-sys`): public domain; its authors disclaim copyright.
- **Silero VAD** (`speech/silero_vad_v5.onnx`), MIT: Copyright (c) 2020-present Silero Team.
- **@ricky0123/vad-web** (`speech/vad.worklet.bundle.min.js` and its loader): declared ISC; the package ships no licence text or copyright line.
- **ONNX Runtime** (`onnxruntime-web`, `speech/ort-wasm-*`), MIT: Copyright (c) Microsoft Corporation. The WebAssembly build contains further third-party code; ONNX Runtime's notices for it are in [licenses/onnxruntime.txt](licenses/onnxruntime.txt) and at the end of `THIRD_PARTY_LICENSES.txt`.
- **Kokoro symbol table** (`src/lib/tts/kokoroVocab.ts`, from hexgrad/Kokoro-82M's `config.json`): Apache-2.0.
- **Rust standard library**, MIT or Apache-2.0: copyrights are retained by the Rust project's contributors.
- **Microsoft Edge WebView2 loader** (linked through `webview2-com-sys`): BSD-style licence, [below](#webview2-loader).
- **NSIS** (the installer and uninstaller program): zlib/libpng licence (https://nsis.sourceforge.io/License).

The Whisper models, the Kokoro model and voices, and the misaki lexicons are not part of the installer. Orbit downloads them when you set up voice.

### MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### WebView2 loader

```
Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors 
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Code dependencies

Every Rust crate and npm package in the Windows build is listed with its licence and notice texts in `THIRD_PARTY_LICENSES.txt`, generated for each release by `bun scripts/licenses.ts`. They are under MIT, Apache-2.0, ISC, 0BSD, BSD-style, Zlib, BSL-1.0, CC0-1.0, Unicode-3.0, CDLA-Permissive-2.0 (the `webpki-roots` certificate data), the Unlicense and MPL-2.0.

The MPL-2.0 crates are used unmodified, and their source is available from crates.io:

- `cssparser` 0.37.0: https://crates.io/crates/cssparser/0.37.0
- `dtoa-short` 0.3.5: https://crates.io/crates/dtoa-short/0.3.5
- `option-ext` 0.2.0: https://crates.io/crates/option-ext/0.2.0
- `selectors` 0.38.0: https://crates.io/crates/selectors/0.38.0
