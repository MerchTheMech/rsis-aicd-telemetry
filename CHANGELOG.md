# Changelog

## Not released yet

- With robot software 2.1 the robot only saves its photos during a mission. The app then shows the number of saved photos in place of "0 cracks".

## 2.0.0 (28 Dec 2026): new app for the final robot

Needs robot software 2.0 (ESP32 firmware 2.0.0). There is no simulated robot in the app any more: every value comes from the robot.

**New**
- Six pages in place of one crowded screen: Drive, Map, Mission, Results, System, Settings. Same app on a laptop, tablet or phone.
- **Battery:** charge and driving time left of both batteries, down to the 20 % reserve. The battery that ends first is always
  in the top bar. The app says whether the time comes from measured or from design power.
- **Signal:** strength, change, and the estimated distance the robot can still drive before the connection is lost, with its
  cautious and optimistic value. The driven path can be coloured by signal.
- **One line says what to do now**, for example: motor power is off, release the E-stop and press ARM; drop in front, drive backwards.
- Motor currents, driver temperature, ESP32 firmware version, brightness of the LED panels.
- Missions show their duration against the battery before they start. A mission does not start with an empty battery or an unknown position.
- "Go to" reports when the robot has arrived or found no way.
- First screen until the robot answers; one address field in place of two.

**Changed for the final hardware**
- Motor power is switched only by the E-stop and the ARM button on the robot; the app enables or disables the drive.
- 2S battery for the motors, 3S battery for the computers, FS5115M head on the ESP32, no IMU.

**Fixed**
- Positions sent to the robot no longer depend on the clock of the laptop.
- A value that stops coming is greyed out or shown as a dash everywhere, not only on some cards.
- The robot no longer jumps on the map while it stands still.

## 1.3.2 (8 Dec 2026): one release per version

**Fixed**
- The release workflow created two GitHub Releases per tag (the nsis and portable targets published in parallel,
  one release got only the blockmap). `/releases/latest` could then point at a release without `latest.yml`,
  and the in-app update check failed. The workflow now builds with `--publish never`, checks that the installer,
  blockmap, portable exe and `latest.yml` exist and carry the tag's version, and publishes them in one
  `gh release create` step with these notes. No change to the app itself.

## 1.3.1 (8 Dec 2026): bug-fix and stability pass

**Fixed**
- **✕ / Close buttons did nothing in Robot control.** Cause: the close button submitted the dialog's form, and the
  *Tilt max* field held the plan default 55° while its limit was still the old head range (max 30°). The browser
  refuses to submit a form with an out-of-range field, so the dialog stayed open. Close buttons now close their
  dialog directly, dialog forms are `novalidate`, the tilt fields take their limits from the head config
  (+15° to +90°), and plan values are clamped when read. Regression tests: `tests/ui.test.js`.
- The Connect dialog had no close button (only Esc): it has one now.
- Enter in the PIN, map-name or plan-name field submitted the form and closed the dialog; it now presses that
  field's own button (Unlock, Save current map, Save plan). Enter never starts the robot.
- **A silent Wi-Fi drop left the app showing LIVE indefinitely.** The link now reconnects when 3 probes in a row fail and
  nothing has been received for 6 s (measured: CONNECTING after 9.1 s, LIVE again 0.5 s after the robot answers).
- A connection attempt that hangs (wrong IP, `rsis.local` not resolving) is abandoned after 6 s and retried.
- A replaced or closed socket can no longer trigger a second, parallel reconnect.

**Stability**
- Window position is reset if it would be off every screen (monitor unplugged, projector).
- Hung view: Wait / Reload prompt. Crashed view: reloads, stops after 3 crashes in a minute instead of looping.
- Dropping a file on the window no longer replaces the app; the window only ever shows the bundled app.
- Updater: never two dialogs at once, no repeated prompt for the same version, the menu shows download progress.
- The mission state log is capped at 2000 entries.

**Tested (Linux build of the same code):** 12 node tests; click-through of all 42 main-screen buttons, every dialog
tab button, all close paths and keys, with no failures and no console errors; link kill, freeze and recover; ops
server with PIN, journal and all four download types; 3-minute mission soak (JS heap 3 to 4 MB, no growth);
update 1.3.1 to 1.3.2 (download, sha512, replace, restart). Windows: VERIFY with this release.

## 1.3.0 (8 Dec 2026)
First GitHub release: Electron desktop app, downloads saved to one folder, one-click updates from GitHub Releases.
