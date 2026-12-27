# Third-party notices · 第三方声明

OMP Pocket is an independent companion to [Oh My Pi](https://omp.sh/). The project's [MIT license](LICENSE) covers the original Pocket code and documentation. Other projects keep their own licenses.

OMP Pocket 是独立项目。下列第三方代码、图标和字体保留各自的许可。安装时使用 [`bun.lock`](bun.lock) 中锁定的依赖版本。自行打包或分发时请一并保留相应声明。

## What travels with a copy

- The unmodified Oh My Pi icons come from the [upstream site assets](https://github.com/can1357/oh-my-pi/tree/v19.6.0/site/public). See [source details](web/omp/SOURCE.md) and the full [MIT notice](web/omp/LICENSE). The icon also appears in the screenshots. The macOS build includes the Pocket and icon licenses under `Contents/Resources`.
- The offline `OMP-Pocket.html` file embeds the Pocket and icon notices, plus the full license notices of **fflate** and **Temml**. The served browser bundle carries the same notices. See [the bundler](scripts/bundle.ts) and [license loader](src/browser-license.ts).
- The Mermaid worker carries the package's `LICENSE` and `THIRD_PARTY_NOTICES` in both `/mermaid.js` and the offline demo.
- A running host serves PDF.js assets from the installed package. Its license is served at `/pdf/LICENSE` on your own authenticated site. The CMap and standard font license files remain alongside those resources at `/pdf/cmaps/LICENSE`, `/pdf/standard_fonts/LICENSE_FOXIT` and `/pdf/standard_fonts/LICENSE_LIBERATION`.
- Source downloads do not bundle the OMP binary, a model provider, cloudflared, Homebrew, Bun, tmux or a dependency directory. If you redistribute a build with extra artifacts, include the licenses for those artifacts.

## Direct runtime packages

| Package | Version | License | Role |
| --- | --- | --- | --- |
| [@oh-my-pi/pi-wire](https://github.com/can1357/oh-my-pi) | 19.6.0 | MIT | OMP protocol |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.4 | MIT | Read ZIP-based documents |
| [jose](https://github.com/panva/jose) | 6.3.1 | MIT | Verify Access tokens |
| [Mermaid](https://github.com/mermaid-js/mermaid) | 13.0.0 | MIT, separate third-party notices | Render diagrams locally |
| [pdfjs-dist](https://mozilla.github.io/pdf.js/) | 6.5.438 | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0), separate resource notices | Render PDFs |
| [Temml](https://temml.org/) | 0.14.1 | MIT | Typeset math |
| [web-push](https://github.com/web-push-libs/web-push) | 4.0.0 | [MPL-2.0](https://www.mozilla.org/MPL/2.0/) | Send opt-in notifications |

The installed packages include their own license files. The complete dependency graph, including development tools, is recorded in [the lockfile](bun.lock).
