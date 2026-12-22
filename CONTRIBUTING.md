# 参与开发 · Contributing

欢迎先从离线演示复现一个具体问题。第一步只需要解压项目，在电脑上打开 [`OMP-Pocket.html`](OMP-Pocket.html)。说明设备、系统、浏览器、主屏幕或 Safari 标签页、最短操作步骤、期望和实际结果。用演示数据截图，先裁掉无关区域。[安全问题请私下报告](SECURITY.md)。

Start with the offline demo. Tell us the device, OS, browser, Home Screen or Safari tab, minimal steps, what you expected and what you saw. Include only screenshots of synthetic data. [Report security issues privately](SECURITY.md).

## 准备环境 · Set up

Ubuntu 与 WSL2 测试版请从 [Linux 指南](docs/LINUX.md) 开始。独立终端用 `bun run linux:cli` 检查命令行，Ubuntu 上另有 `bun run linux:real` 和 `bun run linux:e2e`。完整的虚拟机复验会改动客机软件包、用户和系统服务并重启客机，只能在专用测试机上运行。

For the Ubuntu and WSL2 preview, start with the [Linux guide](docs/LINUX.en.md). Run `bun run linux:cli` on either host. Ubuntu also runs `bun run linux:real` and `bun run linux:e2e`. The full Lima suite changes packages, creates a test user, changes services and restarts the guest. Use only disposable test VMs.

完整的主机与设备测试在 macOS 上运行。先按[安装指南](docs/INSTALL.md)准备独立版 OMP、Bun、Homebrew Python、tmux 及 cloudflared。浏览器测试还需要 Node.js。下列检查不要求购买域名、创建隧道、连接生产设备或填写真实模型密钥。

Use macOS for host and device tests. Follow the [local setup steps](docs/INSTALL.en.md) for the standalone OMP executable, Bun, Homebrew Python, tmux and cloudflared. Browser tests also require Node.js. Use a source folder under the macOS home directory. These tests use disposable fixtures. You can skip domain registration, Cloudflare setup and real model credentials.

```sh
brew install node
bun install --frozen-lockfile --ignore-scripts
bunx --no-install playwright install webkit chromium
bun run check
bun run format:check
bun run setup:test
bun run readme:test
bun run language:test
bun run public:test
```

前端改动后运行 `bun run demo` 重建离线 HTML，一并提交源码和产物。涉及会话、文件、设备或通知时，按[复验方法](docs/QA.md)补测对应流程。请说明真实设备、浏览器模拟和本机替身各测了什么。

After browser changes, run `bun run demo` to regenerate the single-file demo. Commit both the source and the rebuilt HTML. For changes to sessions, files, notifications or device trust, run the relevant [test suites](docs/QA.md). Distinguish physical device checks from browser emulation and local fixtures.

## 提交之前 · Before sharing

- 只提交相关文件。用 `git status --short`、`git diff --cached --stat` 和 `git diff --cached --check` 复核暂存区。请勿提交真实工作目录、聊天记录、令牌、设备文件、安装配置、外网地址、二维码或客户文件。
- Stage only the intended files. Check every screenshot and generated asset. Use reserved domains like `example.com` in documentation and throwaway fixtures in tests. Never submit operator settings, browser state, uploads, access links or project data.
- 在拉取请求里写明使用场景、改动和测试结果。只贡献有权按本项目 [MIT 许可](LICENSE) 分发的内容，保留相应的第三方声明。
- Describe the use case, the change and the checks you ran. Submit only material you can contribute under [MIT](LICENSE), retaining applicable third-party notices.


## 检查发布文件 · Check a distribution

在 Git 工作副本中先暂存拟发布的改动，再运行 `bun run public:check`。这个命令检查整个 Git 暂存区。检查打好的源码包时，使用下一行命令，把路径替换为你自己的 ZIP。

```sh
python3 -I -B scripts/check-public.py --zip /path/to/source.zip
```

需要匹配本机域名或私有工具名时，可附加 `--deny-file /path/outside/repo.txt`，文件每行一个词条。该文件必须留在仓库外。检查只显示条目序号和原因，不输出命中的原文。请另行检查 Git 历史、发布附件、截图内容和二维码。

Use `bun run public:check` after staging changes. It scans the entire Git index, including unmodified entries. Use the Python command above to check a source ZIP without extracting it. Optionally supply `--deny-file /path/outside/repo.txt` with one local name per line. Keep this file outside the repository. Findings show one-based entry numbers and reasons, never the matched text. The scan covers common file, string and image metadata mistakes. It cannot verify Git history, release assets, visible pixels or QR codes. Review those separately.
