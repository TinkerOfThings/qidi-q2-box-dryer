"""login_lock.py against a stand-in for Moonraker (no printer needed)."""
from __future__ import annotations

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "installer", "fluidd"))
import login_lock as ll  # noqa: E402

ORIGINAL = """[server]
host: 0.0.0.0

[authorization]
trusted_clients:
    10.0.0.0/8
    127.0.0.0/8

    192.168.0.0/16
    FE80::/10
cors_domains:
    *.lan

[history]
"""


@pytest.fixture()
def printer(tmp_path, monkeypatch):
    conf = tmp_path / "moonraker.conf"
    conf.write_text(ORIGINAL)
    conf.chmod(0o640)

    class P:
        path, users, state = conf, ["_TRUSTED_USER_", "me"], "standby"
        running, restarts, broken = ll.entries(ORIGINAL), 0, 0
        host, service, service_works, busy_restart = "0.0.0.0", False, True, False

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/access/users/list":
                r = {"users": [{"username": u} for u in P.users]}
            elif self.path.startswith("/printer/objects/query"):
                r = {"status": {"print_stats": {"state": P.state}}}
            else:
                r = {"config": {"authorization": {"trusted_clients": P.running}, "server": {"host": P.host}}}
            self.send_response(404 if "print_stats" in self.path and not P.state else 200)
            self.end_headers()
            self.wfile.write(json.dumps({"result": r}).encode())

        def log_message(self, *a):
            pass

    def fake_run(cmd, **kw):
        if cmd[0] == "hostname":
            return ll.subprocess.CompletedProcess(cmd, 0, "192.168.1.20 fe80::1\n", "")
        if cmd[-1] == ll.UNIT:
            P.service = cmd[1] in ("enable", "restart")
        if cmd[-1] != "moonraker":
            return None
        P.restarts += 1
        if P.broken:
            P.broken -= 1
        else:
            P.running, P.host = ll.entries(conf.read_text()), ll.host(conf.read_text())
            # Moonraker cannot take the whole network's port while the service has it
            P.busy_restart |= P.service and P.host == ll.OPEN

    web = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=web.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
    monkeypatch.setattr(ll, "CONF", str(conf))
    monkeypatch.setattr(ll, "API", "http://127.0.0.1:%d" % web.server_port)
    monkeypatch.setattr(ll.subprocess, "run", fake_run)
    monkeypatch.setattr(ll.time, "sleep", lambda s: None)
    (tmp_path / "sys").mkdir()
    monkeypatch.setattr(ll, "UNIT_PATH", str(tmp_path / "sys" / "lock.service"))
    monkeypatch.setattr(ll, "PROGRAM", str(tmp_path / "sys" / "lock"))
    monkeypatch.setattr(ll, "answers", lambda: P.service and P.service_works)
    monkeypatch.setattr(ll, "nginx", lambda: "/usr/sbin/nginx")
    monkeypatch.setenv("MOONRAKER_WAIT", "3")
    yield P
    assert not P.busy_restart
    web.shutdown()
    web.server_close()


MONITOR, STUDIO, PRINTER = "192.168.1.10", "192.168.1.30", "192.168.1.20"


def locked(printer):
    return printer.service and printer.host == "127.0.0.1" == ll.host(printer.path.read_text())


def untouched(printer):
    return (printer.path.read_text() == ORIGINAL and not printer.service
            and not os.listdir(printer.path.parent / "sys")
            and sorted(os.listdir(printer.path.parent)) == ["moonraker.conf", "sys"])


def on(*trust):
    return ll.main(["on"] + [x for t in trust for x in ("--trust", t)])


def test_on_then_off(printer):
    assert on(MONITOR, STUDIO, MONITOR) == 0
    text = printer.path.read_text()
    assert ll.entries(text) == ["127.0.0.0/8", "::1/128", MONITOR, STUDIO, PRINTER]
    assert locked(printer)
    assert text.split("cors_domains")[1] == ORIGINAL.split("cors_domains")[1]
    assert printer.path.stat().st_mode & 0o777 == 0o640
    printer.path.write_text(text + "[update_manager]\n")  # changed later by someone else
    assert ll.main(["off"]) == 0
    assert printer.path.read_text() == ORIGINAL + "[update_manager]\n"
    assert not printer.service and printer.host == "0.0.0.0"
    assert sorted(os.listdir(printer.path.parent)) == ["moonraker.conf", "sys"]
    assert not os.listdir(printer.path.parent / "sys")


def test_on_twice_still_undoes_to_the_original(printer):
    assert on(MONITOR) == 0 and on(MONITOR, STUDIO) == 0
    assert locked(printer) and STUDIO in printer.running
    assert ll.main(["off"]) == 0
    assert untouched(printer)


@pytest.mark.parametrize("state", ["printing", "paused"])
def test_refuses_during_a_print(printer, state, capsys):
    printer.state = state
    assert on(MONITOR) == 1
    assert state in capsys.readouterr().err
    assert printer.path.read_text() == ORIGINAL and printer.restarts == 0


def test_refuses_while_the_printer_starts(printer, capsys):
    printer.state = None
    assert on(MONITOR) == 1
    assert "not ready" in capsys.readouterr().err
    assert untouched(printer) and printer.restarts == 0


def test_refuses_without_an_account(printer, capsys):
    printer.users = ["_TRUSTED_USER_", "_API_KEY_USER_"]
    assert on(MONITOR) == 1
    assert "account" in capsys.readouterr().err
    assert printer.path.read_text() == ORIGINAL


@pytest.mark.parametrize("trust", [[], ["192.168.0.0/16"], ["0.0.0.0"], ["nuc"], ["1.2.3.4\n[x]"],
                                   ["fe80::1%x\nExecStart=/bin/sh"], ["127.0.0.1"]])
def test_refuses_bad_addresses(printer, trust):
    assert on(*trust) == 1
    assert printer.path.read_text() == ORIGINAL and printer.restarts == 0


def test_puts_settings_back_if_moonraker_fails(printer, capsys):
    printer.broken, printer.running = 1, []
    assert on(MONITOR) == 1
    assert untouched(printer)
    assert "put back" in capsys.readouterr().err and printer.restarts == 2


def test_refuses_force_logins_and_unknown_layout(printer):
    printer.path.write_text(ORIGINAL.replace("cors_domains", "force_logins: True\ncors_domains"))
    assert on(MONITOR) == 1
    printer.path.write_text("[server]\n")
    assert on(MONITOR) == 1
    assert printer.restarts == 0


def test_a_swapped_file_cannot_change_a_system_file(printer, tmp_path, monkeypatch):
    victim = tmp_path / "victim"
    victim.write_text("secret")
    victim.chmod(0o600)

    def swap(*a):  # an ordinary user puts a link in place of the new file
        for name in os.listdir(tmp_path):
            if name.startswith(".login-lock-"):
                os.unlink(tmp_path / name)
                os.symlink(victim, tmp_path / name)
        return real_fsync(*a)
    real_fsync = os.fsync
    monkeypatch.setattr(ll.os, "fsync", swap)
    printer.path.chmod(0o666)
    ll.write(str(printer.path), "x", str(printer.path))
    assert victim.stat().st_mode & 0o777 == 0o600 and victim.read_text() == "secret"


def test_status_warns_when_the_printer_got_another_address(printer, monkeypatch, capsys):
    assert on(MONITOR) == 0 and ll.main(["status"]) == 0
    assert "WARNING" not in capsys.readouterr().out
    monkeypatch.setattr(ll, "own_addresses", lambda: ["192.168.1.77"])
    assert ll.main(["status"]) == 0
    assert "run on again" in capsys.readouterr().out
    assert on(MONITOR) == 0 and PRINTER not in ll.entries(printer.path.read_text())


def test_off_without_on(printer):
    assert ll.main(["off"]) == 1
    assert printer.path.read_text() == ORIGINAL


def test_no_lock_if_the_port_does_not_answer(printer, capsys):
    printer.service_works = False
    assert on(MONITOR) == 1
    assert "7125" in capsys.readouterr().err
    assert untouched(printer) and printer.host == "0.0.0.0" and printer.restarts == 2


def test_failed_change_keeps_the_earlier_lock(printer):
    assert on(MONITOR) == 0
    before = printer.path.read_text()
    printer.broken = 1
    assert on(MONITOR, STUDIO) == 1
    assert printer.path.read_text() == before and locked(printer)
    printer.service_works = False
    assert on(MONITOR, STUDIO) == 1
    assert printer.path.read_text() == before and locked(printer)
    printer.service_works = True
    assert ll.main(["off"]) == 0 and untouched(printer)


def test_failed_undo_keeps_the_lock(printer):
    assert on(MONITOR) == 0
    printer.broken = 1
    assert ll.main(["off"]) == 1
    assert locked(printer)
    assert ll.main(["off"]) == 0 and untouched(printer)


def test_after_a_firmware_update_replaced_the_settings(printer, capsys):
    assert on(MONITOR) == 0
    printer.path.write_text(ORIGINAL)
    printer.service = False  # it steps aside, see test_serve
    assert ll.main(["status"]) == 0
    assert "OFF" in capsys.readouterr().out
    assert on(MONITOR) == 0 and locked(printer)
    assert ll.main(["off"]) == 0 and untouched(printer)


def test_edited_settings_cannot_reach_the_service(printer):
    assert on(MONITOR) == 0
    unit = (printer.path.parent / "sys" / "lock.service").read_text()
    printer.path.write_text(printer.path.read_text().replace(MONITOR, "1.2.3.4 ; %n\n    x; y"))
    printer.broken = 1
    assert on(MONITOR, STUDIO) == 1
    assert (printer.path.parent / "sys" / "lock.service").read_text() == unit == ll.UNIT_TEXT
    assert "User=www-data" in unit and "PartOf=moonraker.service" in unit


@pytest.mark.parametrize("old,new", [("host: 0.0.0.0", "host: all"), ("host: 0.0.0.0", "host: 127.0.0.1"),
                                     ("host: 0.0.0.0\n", ""), ("host: 0.0.0.0", "host: 0.0.0.0\nport: 7130")])
def test_refuses_another_listen_address(printer, old, new):
    printer.path.write_text(ORIGINAL.replace(old, new))
    assert on(MONITOR) == 1 and printer.restarts == 0


def test_serve(printer, monkeypatch, tmp_path):
    """nginx follows the printer's addresses, restarts after a crash, and leaves the port
    to Moonraker when the settings are replaced."""
    printer.path.write_text(ORIGINAL.replace("0.0.0.0", "127.0.0.1"))
    monkeypatch.setenv("RUNTIME_DIRECTORY", str(tmp_path / "sys"))
    monkeypatch.setattr(ll.signal, "signal", lambda *a: None)
    addresses, log = ["192.168.1.20"], []

    class Nginx:
        def __init__(self, cmd):
            text = (tmp_path / "sys" / "nginx.conf").read_text()
            assert "@" not in text
            log.append(ll.re.findall(r"listen (\S+):7125;", text))
            self.code = None

        def poll(self):
            return self.code

        def terminate(self):
            log.append("stop")
            self.code = 0

        def wait(self, timeout=None):
            pass

    children = []
    monkeypatch.setattr(ll.subprocess, "Popen", lambda cmd: children.append(Nginx(cmd)) or children[-1])
    monkeypatch.setattr(ll, "own_addresses", lambda: list(addresses))

    def crash():
        children[-1].code = 1

    steps = [lambda: None, crash, lambda: addresses.append("192.168.1.9"),
             lambda: os.rename(printer.path, tmp_path / "away"),
             lambda: os.rename(tmp_path / "away", printer.path),
             lambda: printer.path.write_text(ORIGINAL), lambda: sys.exit(0)]
    seconds = []

    def sleep(s):  # one step every 5 seconds
        seconds.append(s)
        if len(seconds) % 5 == 0:
            steps.pop(0)()
        if not printer.path.exists() or len(steps) != 1:
            return
        released.append(log[-1])  # after the settings were replaced
    released = []
    monkeypatch.setattr(ll.time, "sleep", sleep)
    with pytest.raises(SystemExit):
        ll.main(["serve"])
    one, two = ["192.168.1.20"], ["192.168.1.20", "192.168.1.9"]
    assert log == [one, one, "stop", two, "stop"]
    assert released[:2] == [two, "stop"]  # gone within a second
