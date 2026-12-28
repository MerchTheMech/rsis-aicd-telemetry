# RSIS-AICD Telemetry

Desktop operator app (Windows) for the **RSIS-AICD** wall and floor crack-inspection robot, EMU capstone, Group 4.
It is the same app the robot serves at `http://rsis.local:8080`, packaged with Electron so it installs and
updates like a normal Windows program.

**Download:** [latest release](https://github.com/MerchTheMech/rsis-aicd-telemetry/releases/latest) →
`RSIS_AICD_Telemetry_Setup_<version>.exe` (installs per user, no administrator rights) or the portable `.exe`.
The installer is not code-signed, so SmartScreen asks once: **More info ▸ Run anyway**.

## Using it

1. Switch the robot on and wait about one minute. Connect the computer to the same Wi-Fi as the robot.
2. Start **RSIS-AICD Telemetry**. It finds the robot at `rsis.local`; another address can be entered on the first screen or in Settings.
3. Release the red E-stop, press the ARM button on the robot, then **Enable drive**.
4. Settings: enter the operator PIN once (needed for maps, saved inspections and restarts).

| Page | For |
|---|---|
| Drive | camera, driving, camera head, light, drop sensors, small map |
| Map | make, save and load maps, set the position, go to a point, signal along the path |
| Mission | draw an inspection beside a wall, start, pause, end |
| Results | cracks with photos, reports, downloads |
| System | batteries with time left, signal with distance left, motors, devices, messages |
| Settings | address, PIN, robot software, appearance, keys |

Downloads are saved without a question into **Documents\RSIS-AICD Telemetry** (**File > Open saved files folder**, Ctrl+O).

> **Safety:** the STOP button in the app is a software stop. The red E-stop on the robot is the only emergency stop.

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
npm start
node --test "tests/*.test.js"
```

`web/` is a copy of `ros2_ws/src/rsis_telemetry/web/` from the robot software. Change it there and copy it here
(or the other way round) so the robot's browser version and the desktop app stay the same.

| Path | What |
|---|---|
| `main.js` | Electron main process: window, menu, downloads to one folder, updater, security settings |
| `web/` | the operator app (HTML, CSS, JS, Archivo font under OFL) |
| `tests/` | node tests: messages with NaN, driving, warnings, mission planner and duration, zip writer, page structure |
| `res/`, `assets/` | icons |
| `.github/workflows/` | `test.yml` on every push, `release.yml` on version tags |

## Status

Tested against the complete robot software 2.0 on a Linux bench: the real ESP32 firmware, bridge, SLAM, navigation, missions and
crack analysis, with simulated sensors (`tests/bench` in the robot software). Not tested on the real robot yet.
Time and distance left are estimates; the robot software's README says how they are made.

Security: context isolation and sandbox on, no Node.js in the page, the window cannot navigate away from the
bundled app, only `http(s)` links open, all permission requests are refused, updates are checked against the
sha512 in `latest.yml` and downloaded over HTTPS from GitHub.

All rights reserved, RSIS-AICD Group 4 (no open-source licence chosen yet). Archivo font: SIL Open Font License 1.1.
