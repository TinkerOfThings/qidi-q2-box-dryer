# Safety

Scope: the Fluidd box card (`installer/fluidd/`) and the QIDI Box
hardware it can command — a 4-slot filament box with a heated dryer
(`heater_generic heater_box1`, firmware target_max 90 °C; the card/QIDI client
enforce a dryer range of 45–65 °C) and
motorised filament load/unload/eject. The card exposes LOAD/UNLOAD/EJECT
buttons (gated; see rule 6). The printer is the QIDI Q2
(`QD_Q2_01.01.03.04`, Moonraker :7125, Fluidd :80/:10088).

## Non-negotiable rules

1. **Only VERIFIED commands in the UI.** Every G-code the card emits must be
   listed VERIFIED in `docs/COMMAND-REFERENCE.md` with its argument syntax and
   observed effect. Never wire a command whose parameter list has not been seen
   in the stock UI bundle, the touchscreen binary strings, or on hardware.
2. **Never send motion/heating/filament commands while a print or dry cycle is
   active** unless the flow is the intended one. The dryer strip is gated on
   `webhooks.state == "ready"`, `print_stats.state` not printing/paused, and
   `box_extras.boxes[0].dry_state == 0` before it will start; the filament
   edit select is gated on not printing. Check `print_stats.state`,
   `dry_state`, and `heater_generic heater_box1.target` before acting.
3. **Dryer arguments are validated in the UI:** temperature **45–65 °C**
   (QIDI client dryer range; firmware heater limit 90) and hours 1–24, both
   whole integers (firmware rejects fractions with HTTP 400). Start requires an
   explicit `window.confirm` and is re-checked with a fresh status query after
   the dialog (a failed re-query blocks the start); stop requires its own confirm.
4. **Spool rotation** (`box_drying_roll_enable`) is a plain boolean save
   variable, but only toggled from the card's checkbox; it does not run with
   `dry_state == 0`. **Rotation is blocked in the card UI while filament is in
   any box slot** (`box_inserted_N=1`), loaded (`loaded_slot slot0..3`) or at
   the extruder (runout sensor): the card disables the checkbox, refuses
   enabling the save variable, and refuses to start drying while rotation is on
   and filament is present. This is a UI check
   only — the console, touchscreen or gcode API can still toggle the save
   variable; there is no firmware interlock. Turn rotation off / remove the
   spool first.
5. **Filament metadata edits** (`UPDATE_FILAMENT_INFORMATION`) only rewrite
   the slot's vendor/filament/colour/metadata. They do not move filament.
   Apply is asynchronous (observed up to ~27 s; Klipper can show BUSY) — wait
   for `filament_info` to change instead of re-sending; the firmware can log
   `did not recognize the filament` for those edits.
6. **LOAD / UNLOAD / EJECT / READ_RFID are physical flows.** Known facts:
   `LOAD_FILAMENT_CONTROL SLOT=n` heats the extruder to 280 °C and, if filament
   is not threaded to the box ID reader, pauses at `BOX_LOAD` and leaves the
   Klipper G-code queue hung (M105/STATUS time out). `READ_RFID SLOT=n`
   blocks 17–58 s. `EJECT_FILAMENT_CONTROL SLOT=3` was exercised once from the
   API on an idle printer (2026-12-24): HTTP 200 after ~24 s, klippy logged
   `Flow completed successfully.`, no pause and no queue hang, filament
   percentages unchanged. The Material Box card's LOAD / UNLOAD / EJECT
   buttons are present and now gated in both template and handler: disabled
   while printing or paused, while `dry_state != 0`, while a box task is
   active, or on empty slots; LOAD/EJECT require a confirm dialog. UNLOAD is
   enabled only for the slot reported by `loaded_slot`, and the RFID button has
   the same busy/paused/drying guard. If Stop cannot disarm keep-dry on the monitor,
   the card keeps a warning until the monitor confirms it is disarmed. The dryer
   strip adds presets, rotation, keep-dry and metadata edit.
7. **Recovery if a flow hangs the queue:** `FLOW_STOP` clears the task queue
   but not `box_button_state`/`is_paused`; the reliable recovery is
   `sudo systemctl restart klipper` on the printer over SSH.
   Never retry a hung LOAD/UNLOAD blindly.
8. **Do not touch Klipper/box config or saved variables** other than the
   documented `SAVE_VARIABLE VARIABLE=box_drying_roll_enable VALUE=1|0`.
   No firmware flashing, no bootloader/emmc writes from this tooling.
9. **Reversibility:** the Fluidd integration is non-destructive and
   byte-reversible — `restore_fluidd_integration.sh` returns Fluidd to the
   factory bytes. Take a full backup first with `tools/backup_printer.sh`.
10. **After a firmware update** Fluidd may be overwritten; re-run the apply
    script and re-verify on hardware before trusting the card again.

## Operator checklist before using the dryer

- [ ] No print running or paused; Klipper `webhooks.state == ready`.
- [ ] `box_extras.boxes[0].is_online == true`, `dry_state == 0`.
- [ ] Target within 45–65 °C (integer) and time 1–24 h (integer).
- [ ] Filament spools in the box can tolerate the chosen temperature.
- [ ] After Start: confirm `dry_state == 1`, `end_time > 0`, `heater_box1.target`
      equals the requested temperature; after Stop/auto-finish confirm
      `dry_state == 0` and `heater_box1.target == 0`.
