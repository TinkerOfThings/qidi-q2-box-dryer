# Moonraker / Klipper interface map (verified live)

All reads are plain HTTP GET on `http://<printer>:7125`; LAN clients are
trusted (no key). Object queries must percent-encode names with spaces.

## Endpoints that work on this Moonraker (1.4.0, QIDI build)
| Endpoint | Use |
|---|---|
| `GET /server/info` | components, api_version, klippy_state (moonraker_version is `?`) |
| `GET /printer/info` | klippy paths, hostname, state (software_version `?`) |
| `GET /machine/system_info` | OS, cpu, memory, network, systemd services |
| `GET /printer/objects/list` | every registered Klipper object |
| `GET /printer/objects/query?<obj>=&…` | telemetry (see below) |
| `GET /printer/gcode/help` | 217 commands + QIDI Chinese descriptions |
| `GET /server/files/list?root=config\|logs\|gcodes\|timelapse` | file listings |
| `GET /server/files/config/<path>` | read config files (incl. `.qidi_filaments/*.json`) |
| `GET /server/files/logs/<file>` | klippy.log, moonraker.log |
| `POST /printer/gcode/script?script=…` | execute G-code  |
| `POST /printer/print/{pause,resume,cancel}` | print control |
| WebSocket `/websocket` | push updates (same objects as `/printer/objects/query`) |

Not available (404): `/machine/update/status`, `/server/configfile`,
`/server/websocket_id`. Update info for compatibility detection is therefore
not obtainable from Moonraker here.

## Objects that carry Box telemetry
Query these in one request (takes ~1 s with the camera streaming):

    box_extras
    multi_color_controller
    heater_generic heater_box1
    aht20_f heater_box1
    temperature_sensor heater_temp_a_box1
    temperature_sensor heater_temp_b_box1
    box_heater_fan heater_fan_a_box1
    box_heater_fan heater_fan_b_box1
    controller_fan board_fan_box1
    box_stepper slot0 … box_stepper slot3
    box485
    ai_func_manager
    save_variables

### `box_extras` (primary source, verified)
```
box_extras:
  loaded_slot: "slot0..3" | "slot16"   # slot16 = external/rack spool
  last_load_slot: "slot16"
  is_tool_change: 0|1
  buffer: {hall0_adc, hall1_adc, photo0, photo1, version}
  boxes: [                          # index = box number (0 = Box 1)
    { aht20_temp, aht20_humidity, box_target_temp,
      dry_state, end_time,          # end_time = remaining minutes (observed)
      is_online,
      hall_pulses,
      box_inserted_0..3, filament_inserted_0..3,
      limit_load_change_count[4], limit_4in1_change_count[4],
      test_date: {box_instert_state, filament_instert_state, *_change_count},
      slots: [{index, vendor, type, info_from_rfid, read_rfid_state,
               color_rgb, temp} ×4],
      filament_info: [{index, filament_id, info_from_rfid, read_rfid_state,
                       vendor_str, filament_str, filament_type,
                       color_rgb_str: ["#RRGGBB"], filament_per,
                       min_temp, max_temp, box_min_temp, box_max_temp} ×4] }
  ]
```
Observed: box 0 present and online, boxes 1..n offline stubs with zeroed fields.

### `multi_color_controller` (state-machine view, verified)
```
multi_color_controller:
  box: { last_load_slot, loaded_slot, is_tool_change, auto_refill: [],
         identity: "box_v1", box_count: 1, b_endstop_state: 1,
         box0_* : flat mirror of box_extras.boxes[0] (incl. dry_state, end_time,
                  aht20_temp/humidity, box_target_temp, is_online,
                  box_inserted_N, filament_inserted_N, slots_N_*, filament_info_N_*) }
  operation: { box_button_state, operate_state, active_slot }
  task: { flow_id, current_queue: [], current_step, is_paused }
  extra: { filament_info }         # slot 16 (external spool)
```
`b_endstop_state` / `e_endstop_state` are live only in `box_extras` on old
firmware; on this (V2) firmware read them from `multi_color_controller.box`
(fall back to `box_extras` if the key exists — the stock UI does this).

### Heaters and sensors
| Object | Fields | Observed |
|---|---|---|
| `heater_generic heater_box1` | temperature, target, power | 65.67 / 65.0 / 0.03 |
| `aht20_f heater_box1` | temperature, humidity | 65.65 / 5 |
| `temperature_sensor heater_temp_a_box1` | temperature, measured_min/max_temp | 71.3, 12.6..120.2 |
| `temperature_sensor heater_temp_b_box1` | same | 67.9, 13.7..111.3 |
| `box_heater_fan heater_fan_a_box1` / `_b_` | speed, rpm | 1.0, null |
| `box_stepper slotN` | runout_button, rfid_state | 1 / 0 |

Hard limits from config (firmware):
`target_max_temp 90`, `max_temp 100`, `min_temp -100`, verify-heater
max_error 400 / gain time 600, NTC sensors -100..130 °C.

### `save_variables` (persisted by Klipper, verified)
`box_count 1`, `enable_box 1`, `auto_reload_detect 1`, `auto_read_rfid 1`,
`auto_init_detect 1`, `box_drying_roll_enable 1`, `slot_sync 'slot-1'`,
`runout_0..16 0`, `color_slotN`, `filament_slotN`, `vendor_slotN`,
`last_load_slot`, `last_load_filament_id`. Written by the UI through
`SAVE_VARIABLE VARIABLE=… VALUE=…`.

## Files on the printer reachable read-only
- `config/printer.cfg`, `config/box.cfg`, `config/drying.conf`,
  `config/moonraker.conf`, `config/fluidd.cfg`, `config/MCU_ID.cfg`,
  `config/saved_variables.cfg`, `config/officiall_filas_list.cfg`,
  `config/klipper-macros-qd/gcode_macro.cfg` (+ `KAMP_Settings.cfg`),
  `config/KAMP/*`, `config/.qidi_filaments/filament-{0.2,0.4,0.6,0.8}.json`
  (filament database, up to 44 KB each), `config/.moonraker.conf.bkp`,
  `config/printer-YYYYMMDD_HHMMSS.cfg` (QIDI keeps timestamped backups).
- `logs/klippy.log` (+ daily rollovers / `.YYYY-MM-DD` archives), `logs/moonraker.log`,
  `logs/crowsnest.log`.
- Camera on port 80: `/webcam/?action=snapshot`, `?action=stream`.

## G-code → HTTP
Klipper `[respond]` prints go to the console; the UI uses
`POST /printer/gcode/script?script=<command>`. Errors come back as HTTP 400 with
`{"error": {"message": …}}` — see docs/COMMAND-REFERENCE.md for the parameter
status of each command.

