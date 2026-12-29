# dsh-auto-update

English | [中文](#中文说明)

Unattended auto-update for **DeepSeek Harness Desktop (Windows)**: checks for core and plugin updates on startup, installs compatible updates without confirmation, shows an in-app banner before restarting, and restarts automatically.

> Only supports the **Windows desktop (NSIS)** build of DSH. Not for macOS, Linux, or standalone `dsh web` CLI installs. Updates restart DSH automatically — save your drafts when the 10-second restart card appears.

## Features

- **Core auto-update**: uses the official desktop update feed (`resources/app-update.yml`), downloads with `curl.exe`, verifies byte size and `sha512` from the feed, and runs NSIS silently (`--updated /S --force-run`).
- **Plugin auto-update**: checks npm `latest` for exact-version plugin dependencies and installs them one by one using **DSH's own bundled pnpm 11** (never a mismatched global pnpm). `link:` / `file:` local packages are skipped.
- **Compatibility gate**:
  - Plugin candidates must accept both the running and planned cores. Invalid ranges on enabled plugins defer the core update.
  - Across a major or `0.x` minor boundary, incompatible enabled plugins and session plugins without explicit support defer the upgrade. Compatible plugin updates can still proceed.
  - Within a boundary, ordinary range mismatches may receive exact `name@version` grants in `compatibility.json`. Session mismatches still block, except for a fingerprint-checked local preset adaptation within `0.4.x`.
- **In-app overlay card**: live progress banner and a 10-second pre-restart warning rendered inside DSH. Dismissible results, auto-fade after 10 minutes, and **zero Windows toast notifications**.
- **Recovery**: backs up profile files before writes (last 10 kept), coordinates with Plugin Manager locks and runs once per profile at a time. Failed plugin installs cool down for 24 hours; core download or install failures for 6 hours.

## Install

### From DSH Plugin Manager / dsh-market

Once listed in the market, search **Auto update** and install. Or install directly from GitHub via Plugin Manager's custom bundle install:

```
github:yonezukenish-alt/dsh-auto-update
```

Use this identifier as written. Restart DSH once after installing. Checks start about 4 seconds after each launch.

## Command-line check

Preview planned actions without changing files or restarting. With system Node, set `DSH_NODE_EXECUTABLE` to the desktop executable if it is not detected. The example uses the desktop runtime:

```powershell
# Using DSH's own runtime (recommended):
$env:ELECTRON_RUN_AS_NODE = "1"
& "C:\Path\To\DeepSeek Harness.exe" "<bundle-dir>\update-dsh.mjs" --dry-run
Remove-Item Env:\ELECTRON_RUN_AS_NODE

# Flags:
#   --dry-run      plan only, write nothing
#   --no-restart   download/install compatible updates but do not restart or install core
```

## Configuration & data

- Skip auto-check for one launch: set environment variable `DSH_SKIP_UPDATE_CHECK=1` before starting DSH.
- Disable temporarily: toggle off the `dsh-auto-update` plugin in Settings → Plugins (or `plugin_manager`).
- Checks send pinned package names to the npm registry and a generated device ID and version to the desktop feed. Installation uses `minimumReleaseAge=0`; newly published versions can be installed immediately. Only use with plugins you trust.
- Files live in `%LOCALAPPDATA%\dsh-auto-update` (other profiles use `profiles/<name>/` below it):
  - `logs/update.log` — append-only run log
  - `state.json` / `status.json` — last run summary, cooldowns, card state
  - `backups/<timestamp>/` — profile `package.json`, lockfile, workspace config, `compatibility.json`
  - `download/` — size- and SHA-512-verified NSIS installers
  - `runtime/` under the base directory — a copy of the bundled Node executable if no independent Node is available

Profiles sharing a desktop installation take turns updating it. For two minutes after an automatic restart, startup checks defer further changes. The compatibility check covers the active profile.

Automatic checks are skipped for custom `DSH_HOME` directories and profiles outside `<DSH_HOME>/profiles/<name>`. Manual checks use `homes/<hash>/` or `external/<hash>/` for their logs, backups and banners. The installation lock is shared. To preview without installing or restarting, use `--dry-run`. Add `--no-restart` to preview which plugins can run on the current core alone.

## License

MIT

---

## 中文说明

仅支持 **Windows 桌面版 DeepSeek Harness（NSIS 安装）**，不支持 macOS、Linux 或纯命令行 `dsh web`。

- **启动即查**：每次打开 DSH 约 4 秒后自动检查核心与 npm 插件更新，能安全更新就直接装、自动重启，无需确认。
- **应用内卡片提醒**：更新中、重启前 10 秒会在 DSH 窗口顶部弹卡片提示“正在更新 / 即将重启，请暂停输入”，不发 Windows 系统通知。
- **兼容检查**：插件候选版本须同时兼容当前和计划安装的核心。跨主版本或 0.x 跨次版本时，已启用插件不兼容、会话插件缺少明确支持范围都会暂缓核心更新。非法范围也会阻止升级。其他兼容插件照常更新。
- **精确豁免**：未跨上述边界时，普通插件的范围不匹配可按精确版本写入 `compatibility.json`。会话插件不兼容仍会暂缓，只有特定本地预设在 0.4.x 内通过基线校验后可例外。
- **插件更新**：只查精确版本依赖，跳过 `link:`、`file:`、Git 等来源。内置 pnpm 11 逐包安装，允许安装刚发布的版本。安装失败冷却 24 小时，核心下载或安装失败冷却 6 小时。
- **预览**：运行 `update-dsh.mjs --dry-run` 只查看计划。加上 `--no-restart` 可预览保留当前核心时能更新的插件。单独使用 `--no-restart` 会实际安装插件。
- **联网范围**：向 npm 注册表查询包名，向桌面更新源发送生成的设备标识和版本。请只使用信任的插件。
- **安装方式**：上架后可在市场搜索“自动更新”安装，或在插件管理里添加 `github:yonezukenish-alt/dsh-auto-update`。安装后重启一次 DSH 生效。
- **数据位置**：`%LOCALAPPDATA%\dsh-auto-update` 下有日志、备份（保留 10 份）和安装包；非 desktop 使用其下的 `profiles/<名称>/`。找不到独立 Node 时会在基础目录的 `runtime/` 缓存内置 Node。共用一个安装目录的 profile 互斥更新，兼容检查只覆盖当前 profile。自动重启后两分钟内再次启动会推迟写入。自定义 `DSH_HOME` 或位于 `<DSH_HOME>/profiles/<名称>` 以外的配置目录会跳过启动检查。手动检查的日志、备份和提示分别存入 `homes/<hash>/` 或 `external/<hash>/`，同一安装目录仍共用更新锁。可在设置中停用插件，或设置 `DSH_SKIP_UPDATE_CHECK=1` 后启动。
