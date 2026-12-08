# RSIS-AICD Telemetry

Desktop operator app (Windows) for the **RSIS-AICD** wall and floor crack-inspection robot, EMU capstone, Group 4.
It is the same app the robot serves at `http://rsis.local:8080`, packaged with Electron so it installs and
updates like a normal Windows program.

**Download:** [latest release](https://github.com/MerchTheMech/rsis-aicd-telemetry/releases/latest) →
`RSIS_AICD_Telemetry_Setup_<version>.exe` (installs per user, no administrator rights) or the portable `.exe`.
The installer is not code-signed, so SmartScreen asks once: **More info ▸ Run anyway**.

## Using it

1. Join the robot's Wi-Fi. Release the red E-stop.
2. Start **RSIS-AICD Telemetry**. It connects to `ws://rsis.local:9090` (rosbridge v2) and `http://rsis.local:8080`
   (photos, results, control API). Press **M** to change the addresses, e.g. to the robot's IP.
3. Follow the five-step **Start** guide (**R** opens Robot control).

No robot? **Robot ▸ Use the mock robot**: everything is simulated and labelled SIMULATED (mock PIN 1234).

Every download (mission zip, *Everything*, logs, *Save session*, CSV, snapshots) is saved without a dialog into
**Documents\RSIS-AICD Telemetry** (**File ▸ Open saved files folder**, Ctrl+O).

> **Safety:** the app is an operator display, not a safety device. The red E-stop on the robot is the only
> emergency stop (ISO 13850:2015). The app's STOP button is a software stop.

## Updates (one click)

The installed app checks GitHub 5 s after it starts and every 6 h (it needs internet; the robot Wi-Fi usually has none,
which is not an error). When a new version exists it asks **Download**, downloads in the background, then asks
**Restart and install**. If the robot is ARMED or on a mission it warns you first, because the link drops for about
10 s while the app restarts (the robot's 200 ms command watchdog stops the motors). Settings, PIN and saved files are kept.
Manual check: **Help ▸ Check for updates**. The portable `.exe` cannot replace itself; it opens the download page.

## Releasing a new version (maintainers)

```sh
npm version patch          # or minor / major: bumps package.json and creates tag vX.Y.Z
git push --follow-tags     # GitHub Actions builds the Windows installer and publishes the release
```

`.github/workflows/release.yml` runs the tests, checks that the tag matches `package.json`, builds on
`windows-latest` with electron-builder (NSIS installer, portable, `latest.yml`) and publishes the release with
the repository's own `GITHUB_TOKEN`. Installed apps see it within 6 h, or at once with **Check for updates**.

## Developing

```sh
npm install
npm start          # real robot
npm run mock       # mock robot
node --test "tests/*.test.js"
```

`web/` is a copy of `ros2_ws/src/rsis_telemetry/web/` from the robot software. Change it there and copy it here
(or the other way round) so the robot's browser version and the desktop app stay the same.

| Path | What |
|---|---|
| `main.js` | Electron main process: window, menu, downloads to one folder, updater, security settings |
| `web/` | the operator app (HTML, CSS, JS, Archivo font under OFL) |
| `tests/` | node tests: NaN-safe JSON, teleop, battery SOC, mission planner, zip writer, dialog close buttons and field limits |
| `res/`, `assets/` | icons |
| `.github/workflows/` | `test.yml` on every push, `release.yml` on version tags |

## Status

| Item | Status |
|---|---|
| App in mock mode, and against the robot's ops server with a simulated rosbridge | tested (Linux build) |
| Update cycle (1.3.0 → 1.3.1 and 1.3.1 → 1.3.2): check, download, sha512 check, replace, restart | tested (Linux AppImage, local feed) |
| Every button, dialog and key; link drop and recovery; 3-min soak | tested (Linux build), see CHANGELOG.md |
| Windows installer from GitHub Actions and update on Windows | **VERIFY** on the first release |
| Real robot over Wi-Fi | **VERIFY** on the robot |

Security: context isolation and sandbox on, no Node.js in the page, the window cannot navigate away from the
bundled app, only `http(s)` links open, all permission requests are refused, updates are checked against the
sha512 in `latest.yml` and downloaded over HTTPS from GitHub.

All rights reserved, RSIS-AICD Group 4 (no open-source licence chosen yet). Archivo font: SIL Open Font License 1.1.
