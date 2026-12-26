# QIDI Q2 box dryer controls for Fluidd

Adds dryer and filament controls for the QIDI Box to the "Control Box" card in the
QIDI Q2's own Fluidd web page. No extra page, and no extra service on the printer unless
you turn on the optional login lock.

**Unofficial.** Not made, checked or supported by QIDI. It patches files on your printer
and can turn on a heater. Read [docs/SAFETY.md](docs/SAFETY.md) first and use it at your own risk.

## What it does

- Shows the real filament name, vendor and colour of each slot instead of `1A ?`.
- Enables LOAD, UNLOAD, EJECT, RFID and the filament selectors only when they are safe to use.
- Adds a dryer strip: temperature (45-65 °C), hours (1-24), Start, Stop, chamber
  temperature, humidity and presets from the printer's `drying.conf`.
- Warns when the chosen temperature is too high for a filament in the box.
- Blocks spool rotation while filament is in the box.
- Works with a Fluidd login. An optional script makes that login count: only devices you
  list can use the printer without it.
- Optional **keep-dry**: heats when the box gets humid and stops when it is dry. This
  part runs on another computer, in
  [printer-monitor](https://github.com/TinkerOfThings/printer-monitor).

## Tested with

QIDI Q2, firmware `QD_Q2_01.01.03.04`, Fluidd bundle `index-nyEzQB9T.js`, one box.
Other versions may not fit. The installer checks this before it writes anything and stops
if the patch does not match.

## Install

See [docs/INSTALLATION.md](docs/INSTALLATION.md). It can be undone at any time, and a
firmware update from QIDI removes it.

## Files

    installer/fluidd/    the patches, the card, the apply and restore scripts, and the login lock
    docs/                installation, safety, command and API notes
    tools/               printer backup and read-only data capture
    tests/               test suite

## Tests

    python3 -m pytest tests

Tests that patch a real Fluidd bundle are skipped unless `QIDI_FLUIDD_FIXTURES` points to a
folder with the factory `index-nyEzQB9T.js` and `sw.js` from your own printer. Those files
are not included here.

## Credits and licence

GPL-3.0-or-later, see [LICENSE](LICENSE).

- `patch_fluidd_box.py` is a modified copy of
  [Qidi-Q2-Fluidd-widget-box-repair](https://github.com/Greg-LFT/Qidi-Q2-Fluidd-widget-box-repair)
  by Greg-LFT (GPL-3.0).
- It uses ideas from
  [qidi-max4-fluidd-box-fix](https://github.com/Assur92/qidi-max4-fluidd-box-fix)
  by Assur92 (GPL-3.0).
- It patches [Fluidd](https://github.com/fluidd-core/fluidd) (GPL-3.0).

Written with AI assistance and tested on a real printer.
