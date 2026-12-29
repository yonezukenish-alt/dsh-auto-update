# Auto update

![Auto update flow](preview.svg)

Checks for DSH Desktop core and plugin updates shortly after startup and installs what it safely can without asking for confirmation.

## What it does

- **Core updates**: reads `resources/app-update.yml`, downloads the NSIS installer over same-origin HTTPS, checks byte size and SHA-512 from the feed, and runs `--updated /S --force-run` silently.
- **Plugin updates**: checks npm registry `latest` versions for pinned semver dependencies in the active profile, using DSH's own bundled pnpm 11 one package at a time. `link:` and `file:` local dependencies are left alone.
- **Compatibility gate**:
  - Plugin updates must accept both the current and planned core. Invalid ranges on enabled plugins defer the core upgrade.
  - Across a major or `0.x` minor boundary, incompatible enabled plugins or session plugins without explicit support defer the upgrade. Compatible plugin updates can still proceed.
  - Within a boundary, ordinary mismatches may receive exact `plugin@version` grants in `compatibility.json` after backup. Incompatible session plugins still block, except for a specific local preset verified against the `0.4.x` baseline.
- **In-app progress card**: while an update is running and before a restart (10-second warning), a banner appears at the top of the DSH window asking you to pause input and save drafts. Finished results can be dismissed and fade after 10 minutes.
- **No system notifications**: everything is shown inside DSH; no Windows toast notifications are sent.

## Requirements and limits

- Windows desktop build of DSH installed via NSIS. Plain CLI `dsh web` installations and macOS/Linux are not supported.
- If a compatible plugin update or core update is applied, DSH closes and relaunches automatically once per update run. Unsaved text in the input box may be lost if not saved during the 10-second warning.
- Failed installs cool down for 24 hours per plugin version. A failure alone does not block core updates, but inconsistent files or compatibility risks do. Failed core downloads and installs cool down for 6 hours.

## Data and controls

Checks send package names to the npm registry and a generated device ID and version to the desktop feed. New releases can install immediately. Logs, state, backups (last 10) and installers are stored in `%LOCALAPPDATA%\dsh-auto-update` (other profiles: `profiles/<name>/` underneath). Custom homes and profiles outside `<DSH_HOME>/profiles/<name>` skip automatic checks. Manual runs store their state under `homes/<hash>/` and `external/<hash>/` respectively. The installation lock remains shared.

- Set environment variable `DSH_SKIP_UPDATE_CHECK=1` before launching DSH to skip automatic checks for that session.
- Run `update-dsh.mjs --dry-run` with `ELECTRON_RUN_AS_NODE=1` on the DSH executable to preview planned actions without changing anything.
