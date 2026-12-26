#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Make the Fluidd login count (runs ON the printer, as root via sudo).

    login_lock.py on --trust <address> [--trust <address> ...]
    login_lock.py off
    login_lock.py status

QIDI's Moonraker trusts the whole home network, so a Fluidd account protects nothing.
"on" trusts only the printer itself and the listed addresses (a computer with QIDI Studio,
a printer-monitor); everyone else has to log in. "off" puts the original list back.
force_logins is not used: it would also lock out the trusted devices.

QIDI's Moonraker believes an address claimed in a request header, so anyone who reaches
it directly could pose as a trusted device. "on" therefore also makes Moonraker answer
only inside the printer, and the service qidi-login-lock runs a small web server (nginx,
which the printer has) on port 7125 of the network. It replaces such claims with the real
address. QIDI's own web server settings are not touched, and Fluidd's normal address does
not depend on this service. (The printer's kernel has no firewall support.)
"""
import argparse
import ipaddress
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

CONF = os.environ.get("MOONRAKER_CONF", "/home/qidi/printer_data/config/moonraker.conf")
API = os.environ.get("MOONRAKER_API", "http://127.0.0.1:7125")
RESTART = os.environ.get("MOONRAKER_RESTART", "systemctl restart moonraker").split()
SELF = ["127.0.0.0/8", "::1/128"]
SYSTEMCTL = os.environ.get("SYSTEMCTL", "systemctl")
UNIT = "qidi-login-lock.service"
UNIT_PATH = "/etc/systemd/system/" + UNIT
PROGRAM = "/usr/local/sbin/qidi-login-lock"
UNIT_TEXT = """[Unit]
Description=Moonraker port 7125 for the network, with the visitors' real addresses
Wants=network-online.target
After=network-online.target moonraker.service
PartOf=moonraker.service

[Service]
User=www-data
RuntimeDirectory=qidi-login-lock
NoNewPrivileges=yes
ExecStart=/usr/bin/python3 %s serve
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target moonraker.service
""" % PROGRAM
NGINX_CONF = """daemon off;
worker_processes 1;
pid @DIR@/nginx.pid;
error_log stderr warn;
events { worker_connections 512; }
http {
    access_log off;
    client_body_temp_path @DIR@/body;
    proxy_temp_path @DIR@/proxy;
    fastcgi_temp_path @DIR@/fastcgi;
    uwsgi_temp_path @DIR@/uwsgi;
    scgi_temp_path @DIR@/scgi;
    map $http_upgrade $connection_upgrade { default upgrade; '' close; }
    server {
@LISTEN@
        client_max_body_size 0;
        proxy_request_buffering off;
        proxy_buffering off;
        location / {
            proxy_pass http://127.0.0.1:7125;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection $connection_upgrade;
            proxy_set_header Host $http_host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_set_header X-Scheme $scheme;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_read_timeout 86400;
            proxy_send_timeout 600;
        }
    }
}
"""
OPEN, INSIDE = "0.0.0.0", "127.0.0.1"  # Moonraker's host without and with the lock
HOST = re.compile(r"^(host[ \t]*[:=][ \t]*)([^\s#;]*)", re.M)
PORT = re.compile(r"^port[ \t]*[:=][ \t]*([^\s#;]*)", re.M)
BLOCK = re.compile(r"^trusted_clients:[^\n]*\n(?:[ \t]+[^\n]*\n|[ \t]*\n(?=[ \t]+\S))*", re.M)


class Refused(Exception):
    pass


def device(text):
    """A plain IPv4 address of a device on the network."""
    try:
        a = ipaddress.IPv4Address(text)
    except ValueError:
        raise Refused("%r is not a single IPv4 address" % text)
    if a.is_unspecified or a.is_multicast or a.is_loopback:
        raise Refused("%s cannot be trusted" % a)
    return str(a)


def is_device(text):
    try:
        return bool(device(text))
    except Refused:
        return False


def backup_path():
    return CONF + ".before-login-lock"


def read(path):
    with open(path, encoding="utf-8", newline="") as f:
        return f.read()


def write(path, text, like):
    """Replace path in one step, with the owner and mode of the file `like`."""
    st = os.stat(like)
    fd, tmp = tempfile.mkstemp(prefix=".login-lock-", dir=os.path.dirname(path) or ".")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
            f.flush()
            # On the open file, not its name: the folder belongs to an ordinary user, who
            # could put a link to a system file in its place.
            if os.geteuid() == 0:
                os.fchown(f.fileno(), st.st_uid, st.st_gid)
            os.fchmod(f.fileno(), st.st_mode & 0o777)
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def block(text):
    found = BLOCK.findall(text)
    if len(found) != 1:
        raise Refused("expected one trusted_clients list in %s, found %d" % (CONF, len(found)))
    return found[0]


def entries(text):
    first, _, rest = block(text).partition("\n")
    words = [first.split(":", 1)[1]] + rest.splitlines()
    return [w.strip() for w in words if w.strip()]


def host(text):
    found = HOST.findall(text)
    if len(found) != 1:
        raise Refused("expected one host line in %s, found %d" % (CONF, len(found)))
    return found[0][1]


def nginx():
    return shutil.which("nginx", path="/usr/sbin:/usr/bin:/usr/local/sbin")


def service_on():
    with open(os.path.abspath(__file__), encoding="utf-8") as f:
        program = f.read()
    for path, text in ((PROGRAM, program), (UNIT_PATH, UNIT_TEXT)):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(path, 0o644)
    for command in (["daemon-reload"], ["enable", UNIT], ["restart", UNIT]):
        subprocess.run([SYSTEMCTL] + command, check=True, timeout=60)


def service_off():
    if os.path.exists(UNIT_PATH):
        subprocess.run([SYSTEMCTL, "disable", "--now", UNIT], check=True, timeout=60)
    for path in (UNIT_PATH, PROGRAM):
        if os.path.exists(path):
            os.unlink(path)
    subprocess.run([SYSTEMCTL, "daemon-reload"], check=True, timeout=60)


def stop(child):
    if child and child.poll() is None:
        child.terminate()
        try:
            child.wait(5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def serve():
    """The service: keep nginx on port 7125 of the printer's current addresses. If
    Moonraker's settings go back to the whole network (firmware update), step aside: a
    Moonraker that finds its port taken runs on without answering anyone. For the same
    reason systemd stops this service before Moonraker restarts (PartOf, After)."""
    signal.signal(signal.SIGTERM, lambda *a: sys.exit(0))
    folder = os.environ["RUNTIME_DIRECTORY"]
    conf = os.path.join(folder, "nginx.conf")
    child, current, own, tick = None, [], [], 0
    try:
        while True:
            try:
                if tick % 5 == 0:
                    own = own_addresses()
                want = own if host(read(CONF)) == INSIDE else []
            except (Refused, OSError, ValueError, subprocess.SubprocessError):
                want = current  # file being replaced: look again
            if want != current or (child and child.poll() is not None):
                stop(child)
                child, current = None, want
                if want:
                    listen = "\n".join("        listen %s:7125;" % a for a in want)
                    with open(conf, "w", encoding="utf-8") as f:
                        f.write(NGINX_CONF.replace("@DIR@", folder).replace("@LISTEN@", listen))
                    child = subprocess.Popen([nginx(), "-p", folder, "-c", conf])
                print("port 7125: %s" % (", ".join(want) or "left to Moonraker"), flush=True)
            tick += 1
            time.sleep(1)
    finally:
        stop(child)


def own_addresses():
    """Pages served by the printer may call port 7125: Moonraker allows that only if it
    trusts the address in the page's URL."""
    out = subprocess.run(["hostname", "-I"], stdout=subprocess.PIPE, universal_newlines=True,
                         check=True, timeout=10).stdout
    return [a for a in out.split() if is_device(a)]


def api(path):
    with urllib.request.urlopen(API + path, timeout=5) as r:
        return json.load(r)["result"]


def answers():
    """The service answers on every address of the printer."""
    waiting = own_addresses()
    if not waiting:
        return False
    for _ in range(20):
        for a in list(waiting):
            try:
                with urllib.request.urlopen("http://%s:7125/server/info" % a, timeout=5) as r:
                    if r.headers.get("Server", "").startswith("nginx"):
                        waiting.remove(a)
            except OSError:
                pass
        if not waiting:
            return True
        time.sleep(1)
    return False


def check_ready():
    try:
        users = [u["username"] for u in api("/access/users/list")["users"]
                 if not u["username"].startswith("_")]
        state = api("/printer/objects/query?print_stats=state")["status"]["print_stats"]["state"]
    except (OSError, KeyError):  # Moonraker or the printer is starting
        raise Refused("the printer is not ready yet: nothing was changed, try again in a minute")
    if not users:
        raise Refused("no Fluidd account exists yet: add one in Fluidd first")
    if state in ("printing", "paused"):
        raise Refused("the printer is %s: try again when it is idle" % state)


def restart(text):
    """Restart Moonraker; True once it runs with the settings in text."""
    want = entries(text)
    subprocess.run(RESTART, check=True, timeout=90)
    for _ in range(int(os.environ.get("MOONRAKER_WAIT", "45"))):
        time.sleep(1)
        try:
            conf = api("/server/config")["config"]
            listed = conf["authorization"]["trusted_clients"]
            if (sorted(x.lower() for x in listed) == sorted(x.lower() for x in want)
                    and conf["server"]["host"] == host(text)):
                return True
        except Exception:
            pass
    return False


def apply(new):
    old = read(CONF)
    write(CONF, new, CONF)
    try:
        if restart(new):
            return
        problem = "Moonraker did not come back with the new settings"
    except Exception as e:
        problem = str(e)
    write(CONF, old, CONF)
    try:
        ok = restart(old)
    except Exception:
        ok = False
    raise Refused("%s; previous settings put back%s"
                  % (problem, "" if ok else ", but Moonraker is NOT answering"))


def settings(text, listed, address):
    """text with another trusted list (a whole block) and another host."""
    host(text)
    text = text.replace(block(text), listed, 1)
    return HOST.sub(lambda m: m.group(1) + address, text)


def turn_on(trust):
    listed = []
    for t in trust:
        if device(t) not in listed:
            listed.append(device(t))
    if not listed:
        raise Refused("name at least one address with --trust (for example the computer with QIDI Studio)")
    listed += [a for a in own_addresses() if a not in listed]
    text = read(CONF)
    eol = "\r\n" if block(text).split("\n")[0].endswith("\r") else "\n"
    new = settings(text, eol.join(["trusted_clients:"] + ["    " + x for x in SELF + listed]) + eol,
                   INSIDE)
    if re.search(r"(?mi)^force_logins\s*[:=]\s*true", text):
        raise Refused("force_logins is on: it locks out the trusted devices, remove it first")
    saved = os.path.exists(backup_path())
    active = saved and host(text) == INSIDE
    if not active and host(text) != OPEN:
        raise Refused("Moonraker's host is not %s: this script does not know that setup" % OPEN)
    if PORT.findall(text) not in ([], ["7125"]):
        raise Refused("Moonraker's port is not 7125")
    if not nginx():
        raise Refused("nginx was not found")
    check_ready()
    try:
        if not saved:
            write(backup_path(), text, CONF)
        apply(new)
        service_on()
        if not answers():
            raise Refused("port 7125 does not answer on the network; previous settings put back")
    except BaseException:
        # back to how it was: the earlier lock, or none
        if not active:
            service_off()  # first: it holds the port that Moonraker needs
        if read(CONF) != text:
            apply(text)
        if active:
            service_on()
        elif not saved:
            os.unlink(backup_path())
        raise
    print("[OK] login needed, except from: %s" % ", ".join(SELF + listed))


def turn_off():
    if not os.path.exists(backup_path()):
        raise Refused("nothing to undo: %s does not exist" % backup_path())
    text, before = read(CONF), read(backup_path())
    # Only these two settings go back, so later changes to the file are kept.
    new = settings(text, block(before), host(before))
    active = host(text) == INSIDE
    service_off()  # first: it holds the port that Moonraker needs
    try:
        apply(new)
    except BaseException:
        if active:
            service_on()
        raise
    os.unlink(backup_path())
    print("[OK] original settings are back: the home network is trusted without a login")


def status():
    text = read(CONF)
    locked, saved = host(text) == INSIDE, os.path.exists(backup_path())
    print("trusted without a login: %s" % ", ".join(entries(text)))
    if not locked:
        print("lock: OFF" + (" - the settings were replaced (firmware update?), run on again" if saved else ""))
    else:
        print("lock: on, port 7125 %s" % ("answers" if answers() else
              "does NOT answer on the network (Fluidd's normal address still works)"))
        if [a for a in own_addresses() if a not in entries(text)]:
            print("WARNING: the printer's address has changed. Its old address is still trusted, "
                  "whichever device has it now: run on again")


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("action", choices=["on", "off", "status", "serve"])
    p.add_argument("--trust", action="append", default=[], metavar="ADDRESS")
    a = p.parse_args(argv)
    try:
        if a.action == "on":
            turn_on(a.trust)
        elif a.action == "off":
            turn_off()
        elif a.action == "serve":  # run by the service
            serve()
        else:
            status()
    except (Refused, OSError, KeyError, ValueError, subprocess.SubprocessError) as e:
        print("[ERROR] %s" % e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
