# QIDI Box G-code command reference

Source: `/printer/gcode/help` on 2026-12-23 (217 commands) cross-checked against the QIDI Fluidd
bundle and `printer.cfg` macros.

Status legend:
- **VERIFIED (call site)** — the stock UI emits this exact syntax; safe to mirror.
- **REGISTERED** — the command exists and returns a description, but its
  arguments have NOT been observed. Do not call until confirmed.
- **MACRO** — a `[gcode_macro]` in a config file (definition visible).

## Filament handling (Box slots 0-3, external rack = slot 16)
| Command | Description (QIDI) | Status / syntax |
|---|---|---|
| `LOAD_FILAMENT_CONTROL` | 进耗材 (load) | **VERIFIED** — `LOAD_FILAMENT_CONTROL SLOT=<n>` |
| `UNLOAD_FILAMENT_CONTROL` | 退耗材 (unload) | **VERIFIED** — `UNLOAD_FILAMENT_CONTROL SLOT=<n>` |
| `EJECT_FILAMENT_CONTROL` | 卸载耗材 (eject) | **VERIFIED** — `EJECT_FILAMENT_CONTROL SLOT=<n>`; SLOT=3 on idle printer: ~24 s, klippy `Flow completed successfully.`, no pause/queue hang |
| `READ_RFID` | 读取RFID | **VERIFIED** — `READ_RFID SLOT=<n>` |
| `INIT_RFID_READ` | 开机读取RFID | **VERIFIED** — called by `PRINTER_INIT` delayed_gcode (no args) |
| `UPDATE_FILAMENT_INFORMATION` | 更新耗材信息 | **VERIFIED** — `UPDATE_FILAMENT_INFORMATION SLOT=<n> COLOR='RRGGBB' VENDOR='…' FILAMENT='…'` (from the local qdv2 patch; original firmware path is `SAVE_VARIABLE VARIABLE=color_slotN|filament_slotN|vendor_slotN VALUE=…`) |
| `UNLOAD_FILAMENT` | 退耗材 | REGISTERED (plain unload; distinct from `_CONTROL`) |
| `AUTO_RELOAD_FILAMENT` | 自动续料执行代码 | MACRO — invoked from `filament_switch_sensor.runout_gcode` when `enable_box=1` and `auto_reload_detect=1` |
| `SET_ENABLE_AUTO_RELOAD` | 启用自动续料 | REGISTERED (mirrors `save_variables.auto_reload_detect`) |
| `SET_ENABLE_RFID_READ` | 启用RFID读取 | REGISTERED (mirrors `auto_read_rfid`) |
| `SET_ENABLE_INIT_READ_RFID` | 启用开机时RFID读取 | REGISTERED (mirrors `auto_init_detect`) |
| `TRY_INTO_EXTRUDER` | (macro) | MACRO — purge/prime path |
| `CUT_FILAMENT_1` | (macro) | MACRO — cutter sequence used by load/unload macros |
| `FILAMENT_IN_OUT_HOTEND` | (macro) | MACRO — `T=0..5` extrude/retract steps |
| `AUTO_RELOAD` flow | — | `PRINT_START`/`PAUSE`/`RESUME` macros branch on `enable_box`, `is_tool_change`, `box_count` |

Slot numbering seen in `save_variables`: `slot0..slot15` for box slots (box 0 =
0-3), `slot16` = external/rack spool, `slot_sync 'slot-1'` = none. `loaded_slot`
and `last_load_slot` use `slotN`.

## Drying / Box heater
| Command | Description (QIDI) | Status |
|---|---|---|
| `BOX_START_DRYING` | 开始盒子烘干 | **VERIFIED ON HARDWARE (2026-12-23)** — `BOX_START_DRYING BOX=<n> TIME=<HOURS> TEMP=<°C>` (BOX is 1-based: `BOX=1` → `box_extras.boxes[0]`). Tested: `TIME=5 TEMP=50` → `dry_state=1`, `box_target_temp=50`, `heater_box1.target=50`, `end_time=300`; `TIME=1 TEMP=45` → `end_time=60`, then 60→59 after the first minute. So **TIME is in HOURS and `end_time` is MINUTES remaining**, decremented 1/min; `dry_state` 1 = active, 0 = idle on stop. klippy logs `BOX_DRY started for BOX 1`. Matches the 12:09 run (TIME=8 h → 480 min, ended 20:09). Fractional TIME not tested. |
| `BOX_STOP_DRYING` | 停止盒子烘干 | **VERIFIED ON HARDWARE** — `BOX_STOP_DRYING BOX=<n>` → `dry_state=0`, `end_time=0`, `box_target_temp=0`, `heater_box1.target=0` immediately; klippy logs `DISABLE_BOX_DRY for BOX 1`. |
| `BOX_TEMP_SET` | 打印中设置BOX温度 | **TESTED IDLE (2026-12-24)** — `BOX_TEMP_SET`, `BOX_TEMP_SET TEMP=30/50` all return ok but have **no effect in standby** (`box_target_temp` 0, `heater_box1.target` 0, `dry_state` 0); print-only hook (sets box target while printing; `DISABLE_BOX_HEATER` clears it). No client call site in qidiclient. |
| `SET_BOX_TEMP_CONTROL` | BOX温度控制 | **VERIFIED (call site + idle test)** — qidiclient template is `SET_BOX_TEMP_CONTROL BOX=<n>` only (no extra token). Idle: `BOX=1` (and `BOX=1 ENABLE=1`) returns ok with no state change. Print-time box-heater control hook; not a keep-dry mode. |
| `SET_BOX_BELONG_WITH_ATTR` | 设置BOX左右归属 | REGISTERED — implemented in multi_color_controller.so (`cmd_SET_BOX_BELONG_WITH_ATTR`), no client call site found; args unknown. |
| `DISABLE_BOX_HEATER` | 关闭打印中设置的BOX温度 | Called by `PRINT_END` / `CANCEL_PRINT` macros (no args); accepted idle with no effect. |
| `EX_START_DRYING` / `EX_STOP_DRYING` | 开始/停止外置烘干 | **VERIFIED (call site)** — `EX_START_DRYING TIME=<minutes> TEMP=<°C>` (external rack spool, slot16); `EX_STOP_DRYING` (no args). |
| `PREPARE_FILAMENT_DRY` | macro | MACRO: `G28` then `G1 Y260 F12000` / `G1 Z200 F480` — **moves the printer**, call only when idle and homed intent is clear. |

Safety limits: heater box `target_max_temp: 90` °C, `max_temp: 100` °C,
verify-heater watchdog (max_error 400 s / gain 600 s) enabled. QIDI's own client
enforces drying **45-65 °C, 1-24 h** (`设置烘干温度/时间` validation strings);
the Fluidd card now clamps to 45-65 °C too, presets from
drying.conf (55/60 °C) are inside that range.

Keep-dry: **no firmware keep-dry mode exists.** `dry_state` only takes 0/1;
`BOX_START_DRYING TIME=0 TEMP=30` returns ok but does nothing (dry_state 0,
no heater target); fractional TIME/TEMP are rejected (`unable to parse`).
`BOX_TEMP_SET`/`SET_BOX_TEMP_CONTROL` are print-time box-heater hooks with no
idle effect — they cannot hold a dry temperature after STOP. Keep-dry is therefore
done outside the printer, by the printer-monitor service.

Preset table from `drying.conf` (3 columns: bed / chamber / minutes, all 720):
ABS 90/60, ASA 90/60, PA 90/60, PA-GF 90/60, PA-CF 90/60, PAHT-CF 90/60, PC 90/60,
PET-CF 90/60, PETG 90/60, PETG-CF 70/55, PLA 70/55, PLA-CF 70/55, PPS 90/60,
PPS-CF 90/60, TPU 90/60. (Box-only drying uses the chamber column in practice:
observed 65 °C for an ABS/PETG/PLA mix.)

## Status / UI bookkeeping
`SET_PRINT_MAIN_STATUS MAIN_STATUS=…` (e.g. `filament_unload_7`,
`filament_load_6`), `SET_PRINT_SUB_STATUS SUB_STATUS=…`
(`cut_filamenting`, `unload_filamenting`, `push_filamenting`,
`clean_filamenting`, `flush_filament`, `change_filament`,
`box_filament_exhausted`, `ext_filament_exhausted`), `PUSH_PRINT_STATUS`,
`POP_PRINT_STATUS`, `SMART_STATUS` (macro; sends `ui:sleep` event),
`SAVE_VARIABLE VARIABLE=… VALUE=…`, `SET_FILAMENT_SENSOR SENSOR=… ENABLE=0|1`.
Macros `M603` (load) / `M604` (unload) wrap the manual filament path; `T0..T15`
call `T_MANAGER T=n`; `M4032` flush; `M4029..M4031` cutter helpers.

## Tool change / multi-color
`T_MANAGER T=n` (called by T0..T15 macros), `ACTIVATE_EXTRUDER`,
`multi_color_controller` task queue (`flow_id`, `current_queue`,
`current_step`, `is_paused`) — replenishment and auto tool-change run through
this queue; its commands are internal Klipper extras, not G-code.

## UNVERIFIED / do-not-call list
`BOX_TEMP_SET`, `SET_BOX_BELONG_WITH_ATTR`, `SET_BOX_TEMP_CONTROL` (second
argument), `CS_WEIGHT_BEGIN`, `T_MANAGER`.

Progress: the touchscreen binary `/home/qidi/QIDI_Client/bin/qidiclient`
resolved most box/drying syntaxes (see tables above): `SET_ENABLE_RFID_READ ENABLE=`,
`SET_ENABLE_AUTO_RELOAD ENABLE=`, `SET_ENABLE_INIT_READ_RFID ENABLE=`,
`SAVE_VARIABLE VARIABLE=box_drying_roll_enable VALUE=`, `SAVE_VARIABLE
VARIABLE=enable_box VALUE=`, `UPDATE_FILAMENT_INFORMATION SLOT=<n> COLOR='…'
VENDOR='…' FILAMENT='…'` (the stock client DOES send this — our earlier
"firmware path" note was wrong), `M603 S<n>` load, `M604 T<n>` unload,
`FLOW_RETRY RETRY=1`, `SET_KINSTEMATIC_POSITION` variants, `prepare_filament_dry`
macro. Klippy extras are Cython `.so` with no readable source, so the only
remaining gap is per-command argument validation on a live idle printer.

## More results (verified on hardware 2026-12-23/24)

| Command | Verified result |
|---|---|
| `READ_RFID SLOT=n` | Blocks 17–58 s; logs `1D did not recognize the filament` when no tag; `read_rfid_state` → 1; metadata untouched. |
| `UNLOAD_FILAMENT_CONTROL SLOT=16` | ~22 s, klippy log `Flow completed successfully.`; box state clean. |
| `LOAD_FILAMENT_CONTROL SLOT=3` | Heats extruder to 280 °C, then `BOX_HEAT→BOX_LOAD→BOX_WIPE`; pauses at BOX_LOAD with `QDE_004_020` + `QDE_004_005` ("Please load the filament to 1D first") unless the filament reaches the box ID reader. Leaves `pause_resume.is_paused`, `box_button_state=1` and a hung gcode queue. |
| `FLOW_STOP` | Clears `task` queue but not the paused/button state; recovery from a paused load = `sudo systemctl restart klipper`. |
| `UPDATE_FILAMENT_INFORMATION SLOT=n COLOR="RRGGBB" VENDOR="QIDI" FILAMENT="PLA Basic"` | Works only with double-quoted catalog names (vendor+name). Single quotes / `#` / numeric vendor → "Malformed command" or silent "V2 filament not found". |

