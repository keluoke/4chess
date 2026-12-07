# Third-Party Notices and Open Source Attribution

This document describes the third-party open-source components, models, and derivative assets incorporated in or utilized by **ChessDiff**, including exact upstream sources, pinned commit hashes, cryptographic checksums, build provenance, modifications, and corresponding license obligations.

---

## 1. Maia-3 (Chessformer Neural Network)

- **Project Name**: Maia-3
- **Authors**: Computational Social Science Lab (CSSLab), University of Toronto & Carnegie Mellon University
- **Upstream Repository**: [https://github.com/CSSLab/maia3](https://github.com/CSSLab/maia3)
- **Pinned Upstream Commit**: `1e13597c42d4858b7cfd7cfdae01e297263364b2` (branch: `main`)
- **Model Checkpoints**: Hugging Face [UofTCSSLab/Maia3-5M](https://huggingface.co/UofTCSSLab/Maia3-5M)
- **Pinned Hugging Face Revision**: `b6559de2398d7140b985f28fd2c19fb5e47ddabe`
- **License**: GNU Affero General Public License v3.0 (AGPL-3.0)
- **Full License Text**: [LICENSES/AGPL-3.0.txt](LICENSES/AGPL-3.0.txt)

### Model Weights & Export Pipeline
- **Upstream Checkpoint**: `maia3-5m.pt` (PyTorch format, 7,327,236 parameters across 8 Transformer blocks with GAB geometric attention bias).
- **Export Format**: Zero-copy Float32 binary file (`maia3_model.bin`, 29,326,424 bytes).
- **SHA-256 Checksum**: `6a8ade1cf0727226c5c52f339b8331584b2a0a050578f42ee22b5bed3b4390f1`
- **Conversion Tool**: `scripts/export_weights.py` in this repository. Converts the official PyTorch tensor state dictionary into a 4-byte aligned binary format for zero-copy memory mapping and WebAssembly/Float32 browser execution.
- **Derivative Code**: `engine/maia-inbrowser.js`, `engine/maia-engine.js`, and `engine/maia-worker.js` provide a clean JavaScript reimplementation of the CSSLab Maia-3 model architecture (`maia3/model.py`) and move-prediction interface (`maia3/uci.py`). Under AGPL-3.0, these source files are fully disclosed and available in this repository.
- **Distribution Method**: Because Git repositories and Cloudflare Pages enforce strict 25MB single-file size caps, the model binary is hosted on external CDN (`https://weights.chessdiff.com/maia3_model.bin`) and downloaded on-demand by client browsers into persistent `IndexedDB` (`ModelCache`). No proprietary model locking, DRM, or obfuscation is applied.
- **Official Inference Baseline**: A verification harness comparing the browser JS execution against the upstream PyTorch model is provided in `scripts/verify_official_baseline.py`.

---

## 2. Stockfish Chess Engine & Stockfish.js

- **Project Name**: Stockfish.js (Stockfish 19 WebAssembly Port)
- **Authors & Contributors**:
  - Stockfish.js: Nathan Rugg, Chess.com, LLC, and contributors ([https://github.com/nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js))
  - Stockfish Core: T. Romstad, M. Costalba, J. Kiiski, G. Linscott, and the Stockfish Developers ([https://github.com/official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish))
  - NNUE Evaluation Net: Chris Bao (sscg13)
- **Pinned Upstream Tag**: `v19.0.0`
- **Pinned Upstream Commit**: `9cb3e5066d48f1a35d792afeda36eff37ae60570`
- **Upstream NPM Package**: `stockfish@19.0.0` ([https://www.npmjs.com/package/stockfish](https://www.npmjs.com/package/stockfish) / [https://unpkg.com/stockfish@19.0.0/](https://unpkg.com/stockfish@19.0.0/))
- **License**: GNU General Public License v3.0 (GPL-3.0)
- **Full License Text**: [LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt)

### WebAssembly Binary (`lib/stockfish.wasm`)
- **Exact Upstream Source**: `bin/stockfish-19-lite-single.wasm` in `stockfish@19.0.0`
- **File Size**: 1,787,571 bytes
- **SHA-256 Checksum**: `57ac2d72312aba346760e3f173f687a8c211208e97a87268436f7f0e10bb5387`
- **Byte Verification**: 100% byte-for-byte identical to the official upstream `stockfish-19-lite-single.wasm` package build.
- **Embedded Neural Network**: `nn-61e7af4bb97d.nnue` ([https://tests.stockfishchess.org/nns?network_name=nn-61e7af4bb97d](https://tests.stockfishchess.org/nns?network_name=nn-61e7af4bb97d))
- **Toolchain**: Compiled with Emscripten using Clang 15.0.0 (`llvm-project fbce4a78035c32792b0a13cf1f169048b822c06b`) with single-threaded lite options (`node build.js --single-threaded --lite -f`).

### JavaScript Glue & Wrapper (`lib/stockfish-19.js`)
- **Exact Upstream Base**: `bin/stockfish-19-lite-single.js` in `stockfish@19.0.0`
- **File Size**: 21,597 bytes
- **SHA-256 Checksum**: `26b679d9f135d13e2542de4aca8d89b014151c8f8d7b28f8006c614458372905`
- **Modifications Applied**:
  - Enhanced `instantiateWasm` method: added `WebAssembly.instantiateStreaming` browser streaming instantiation with graceful fallback to `arrayBuffer()` + `WebAssembly.instantiate`.
  - All original copyright headers and GPL-3.0 licensing notices are strictly preserved in lines 1–11.

---

## 3. Licenses & Component Boundary Matrix

### Optional studio engines (2026-10-12)

- **SF19 Standard** uses the unmodified full single-thread glue from `stockfish@19.0.0`, `bin/stockfish-19-single.js` (GPLv3). Corresponding source: [nmrugg/stockfish.js v19.0.0](https://github.com/nmrugg/stockfish.js/tree/54fde71d90c7c403964f6cacef48f7bbec495df1). The complete NNUE WASM is served from `https://weights.chessdiff.com/engines/stockfish-19-standard-v1.wasm`, outside Git and the Pages package. Single-thread mode retains the full network and does not require cross-origin isolation.
  - Glue SHA-256: `72772f8bdd7353e4e24245d946bb831f56bcccf02fa16a779c1b92a6c00e5cc2`
  - WASM: 99,102,793 bytes; SHA-256 `8725c26572762617fd96b2ea83ff130e6640b85815890d682bf8c49db0820721`
- **Maia-3 79M** comes from [UofTCSSLab/Maia3-79M](https://huggingface.co/UofTCSSLab/Maia3-79M), `maia3-79m.pt`, checkpoint SHA-256 `3fc6181d5db789b45a15305732148757ae74efa3e0028e81ba335b462dac45c2`. `scripts/export_weights.py` exports FP16 storage; inference converts tensors to Float32. The CDN artifact `https://weights.chessdiff.com/maia3_79m_fp16_v1.bin` has 83,094,020 tensor parameters, width 1024, 32 heads and 8 blocks. Weight terms follow the upstream checkpoint; the derived JS implementation retains its existing AGPL notice.
  - Export: 166,207,884 bytes; SHA-256 `17ffc09325bedd55e4696fe353fbdd9d65351cc4f724af894af0b58d5670f454`

Both optional artifacts are downloaded on selection/use and cached separately in IndexedDB. Neither binary is included in the extension package. SF19 Standard is offered in the web studio; MV3 extension pages keep the bundled Lite engine.

The studio also offers **Maia-3 23M**, reusing the existing CDN export at `https://weights.chessdiff.com/maia3_23m.bin`. Its M3CF header declares Float32 storage, width 512, 16 heads, 8 blocks and 27,130,884 parameters (approximately 104 MiB). It has a distinct model/report cache key and follows the same browser inference and model delivery path. No additional weight file is uploaded or packaged for this option.

| Component | Upstream / Authors | License | Scope / Boundary | Source / Artifact |
|---|---|---|---|---|
| **ChessDiff Extension UI & Bridge** | ChessDiff Contributors | **MIT** | UI layouts, CSS, board detector, state management | [LICENSE](LICENSE) |
| **Maia-3 Inference Engine** | CSSLab (UofT / CMU) | **AGPL-3.0** | `engine/maia-*.js`, `scripts/export_weights.py` | [CSSLab/maia3](https://github.com/CSSLab/maia3) (commit `1e13597`) |
| **Maia-3 5M Weights** | CSSLab (UofT / CMU) | **AGPL-3.0** | `maia3_model.bin` (exported from `maia3-5m.pt`) | [UofTCSSLab/Maia3-5M](https://huggingface.co/UofTCSSLab/Maia3-5M) (rev `b6559de`) |
| **Stockfish 19 WASM & JS** | Nathan Rugg, Chess.com, Stockfish Devs | **GPL-3.0** | `lib/stockfish.wasm`, `lib/stockfish-19.js` | [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) (v19.0.0, commit `9cb3e50`) |
| **Combined Extension Distribution** | Combined Work | **AGPL-3.0 / GPL-3.0** | Entire packaged ZIP / PWA bundle | [GitHub keluoke/4chess](https://github.com/keluoke/4chess) |

### Licensing Boundary and Combined Work Notice
- **Copyleft Coverage**: Because the extension statically packages and directly links with Stockfish (GPL-3.0) and derives its neural network engine from Maia-3 (AGPL-3.0), the combined work as distributed to end users is governed by the **GNU Affero General Public License v3.0 (AGPL-3.0)** and **GNU General Public License v3.0 (GPL-3.0)**.
- **Permissive Subcomponent Terms**: Developers reusing only the newly authored UI, board detection, and CSS styling without the engine binaries may do so under the permissive terms of the **MIT License**.
- **No Restrictive Tivoization or DRM**: No hardware locking, code obfuscation, or execution barriers are imposed. All corresponding source code is open, inspectable, and buildable directly from this repository.

---

## 4. Full License Texts Included in Repository

- **GNU Affero General Public License v3.0 (AGPL-3.0)**:  
  Complete text is located at [`LICENSES/AGPL-3.0.txt`](LICENSES/AGPL-3.0.txt)
- **GNU General Public License v3.0 (GPL-3.0)**:  
  Complete text is located at [`LICENSES/GPL-3.0.txt`](LICENSES/GPL-3.0.txt)
- **The MIT License**:  
  Full text is located in [`LICENSE`](LICENSE)

## User-facing credits and bundled license access

- Project author and maintainer: **keluoke**. Existing ChessDiff contributor credits are retained.
- Public user guide and credits: https://chessdiff.com/en/guide/#about
- Cburnett SVG pieces: **Colin M. L. Burnett**, GPL-2.0-or-later, from https://github.com/lichess-org/lila/tree/master/public/piece/cburnett; license declared in https://github.com/lichess-org/lila/blob/master/COPYING.md. The SVGs are inlined into JavaScript and given responsive dimensions / light color-scheme; their drawing paths are retained. Full text is shipped as LICENSES/GPL-2.0.txt.
- Maia-3 / Chessformer research authors: **Daniel Monroe, George Eilender, Philip Chalmers, Zhenwei Tang and Ashton Anderson**, CSSLab. See https://openreview.net/forum?id=2ltBRzEHyd and the upstream repository. Keep the per-model source links and conversion records. The 5M and 23M model-card text refers readers to the upstream repository for code/weight terms; the 79M raw README also states AGPLv3. Do not apply the paper's CC BY 4.0 to the code or checkpoints. Code licensing and checkpoint provenance are recorded separately.
- The extension ZIP includes LICENSE, THIRD_PARTY_NOTICES.md, LICENSES and the guide. The full-network Stockfish web runner and its glue are excluded from the MV3 extension package; the extension uses its bundled Lite WASM and links to the web studio for Standard.

## Local diagram recognition (Scan, 1.1.0)

- Recognition lineage: **mdicio/chessimg2pos**, Copyright (c) 2025 Marcodicio, [MIT license](https://github.com/mdicio/chessimg2pos/blob/master/LICENCE). Its upstream README credits linrock/chessboard-recognizer and Elucidation/tensorflow_chessbot. Full upstream license is bundled as `LICENSES/chessimg2pos-MIT.txt`.
- The packaged artifact is the existing 4chess/chesspuzzle fused FP32 CNN export, not a claim of an unchanged upstream checkpoint: `chessimg2pos_weights.bin`, 620,852 bytes, SHA-256 `1475b66a3146a14ecb56eae9624824e366153e2595beee4cffb50b0a34677ac1`. The local fixed-memory C/WASM runner is `chess-cnn.wasm`, 6,349 bytes, SHA-256 `cd54b2122ed679eb5f935785a3db425131591f253d1e961c82ce516b456fe169`. Export lineage and modifications are implemented by chesspuzzle's `scripts/generate_augmented_tiles.py`, `native/vision/chess-cnn.c` and `scripts/build-vision-wasm.sh`.
- Platform-neutral localization, coordinate detection, confidence/legality evidence and Qimi piece matching are synchronized from `chesspuzzle/services/vision/core`. `lib/vision/core-lock.json` pins the source tree, browser build and model hashes. Source bodies are preserved in static factories without eval. Browser capture, worker lifecycle and the WebAdapter remain separate platform code. Package source is available at https://github.com/keluoke/4chess/tree/main/lib/vision.
- Chess legality validation uses **chess.js**, Copyright (c) 2022 Jeff Hlywa, under BSD-2-Clause; the upstream notice is preserved in the generated source and bundled as `LICENSES/chess-js-BSD-2-Clause.txt`.
- Scan recognition runs locally. No Chessvision code, proprietary service or model is incorporated, and no comparative accuracy claim is made.

## Inter variable font

- Author: The Inter Project Authors; https://rsms.me/inter/
- Version: 4.1, unmodified normal-style variable WOFF2 (352,240 bytes).
- Source: https://rsms.me/inter/font-files/InterVariable.woff2?v=4.1
- Local asset: `ui/fonts/InterVariable.woff2`
- SHA-256: `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3`
- License: SIL Open Font License 1.1; full copyright and license in `LICENSES/Inter-OFL-1.1.txt` (upstream v4.1).
- Used locally for study typography, including offline and packaged use. Chinese glyphs use the platform font fallback.

### QR Code Generator for JavaScript

The review report QR uses [qrcode-generator 2.0.4](https://www.npmjs.com/package/qrcode-generator/v/2.0.4) by Kazuhiko Arase. The vendored ES module is `lib/review-qr.js`. See `LICENSES/MIT-qrcode-generator.txt` for the MIT license.

The live replay GIF uses [gifenc 1.0.3](https://www.npmjs.com/package/gifenc/v/1.0.3) by Matt DesLauriers. The vendored ES module is `live/vendor/gifenc-1.0.3.js`. See `LICENSES/MIT-gifenc.txt` for the MIT license.
