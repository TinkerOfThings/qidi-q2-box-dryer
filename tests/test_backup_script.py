"""Tests for tools/backup_printer.sh hardening and optional metadata smoke run."""
from __future__ import annotations

import os
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "tools", "backup_printer.sh")


def test_backup_script_syntax():
    r = subprocess.run(["bash", "-n", SCRIPT], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def test_backup_requires_printer_pw(tmp_path):
    env = {k: v for k, v in os.environ.items() if k != "PRINTER_PW"}
    out = tmp_path / "out"
    env["OUT"] = str(out)
    r = subprocess.run(["bash", SCRIPT], env=env, capture_output=True, text=True, timeout=15)
    assert r.returncode == 2
    assert "PRINTER_PW" in r.stderr
    assert not out.exists()


@pytest.mark.skipif(not os.environ.get("PRINTER_PW"), reason="PRINTER_PW not set")
def test_backup_metadata_smoke(tmp_path):
    out = tmp_path / "out"
    env = dict(os.environ, MODE="metadata", OUT=str(out))
    r = subprocess.run(["bash", SCRIPT], env=env, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    meta = out / "metadata.txt"
    assert meta.is_file() and meta.stat().st_size > 0
    assert (out / "SHA256SUMS").is_file()
    assert meta.stat().st_mode & 0o077 == 0  # umask 077


def test_backup_script_detects_emmc_device():
    src = open(SCRIPT, encoding="utf-8").read()
    assert "mmcblk1" not in src, "eMMC device must be auto-detected, not hardcoded"
    assert "findmnt -n -o SOURCE /" in src
    assert "EMMC" in src


FAKE_SSHPASS = r"""#!/usr/bin/env bash
# Stands in for sshpass+ssh: answers the remote commands of backup_printer.sh.
cmd="${@: -1}"
case "$cmd" in
  *findmnt*) echo /dev/mmcblk9p6 ;;
  *iso_version*) cat >/dev/null; echo "captured metadata"; exit "${FAKE_META_RC:-0}" ;;
  *sfdisk*) cat >/dev/null; [ -n "${FAKE_NO_SFDISK:-}" ] && { echo "sfdisk: not found" >&2; exit 127; }; echo "label: gpt" ;;
  *"dd if="*) cat >/dev/null; echo raw ;;
  *" tar "*) cat >/dev/null
     if [ -n "${FAKE_TAR_EMPTY:-}" ]; then echo "tar: unrecognized option" >&2; exit "$FAKE_TAR_EMPTY"; fi
     tar -C "$FAKE_ROOT" -cf - etc; exit "${FAKE_TAR_RC:-0}" ;;
esac
"""


@pytest.fixture
def backup(tmp_path):
    bindir, root = tmp_path / "bin", tmp_path / "root"
    bindir.mkdir()
    (root / "etc").mkdir(parents=True)
    (root / "etc" / "fstab").write_text("x")
    stub = bindir / "sshpass"
    stub.write_text(FAKE_SSHPASS)
    stub.chmod(0o755)
    out = tmp_path / "out"

    def go(**extra):
        env = dict(os.environ, PRINTER_PW="dummy", PRINTER="printer.invalid", OUT=str(out),
                   FAKE_ROOT=str(root), PATH="%s:%s" % (bindir, os.environ["PATH"]))
        env.pop("MODE", None)
        env.update(extra)
        r = subprocess.run(["bash", SCRIPT], env=env, capture_output=True, text=True, timeout=30)
        return r, out
    return go


def test_full_backup_succeeds_and_tolerates_changed_files(backup):
    r, out = backup(FAKE_TAR_RC="1")  # tar 1 = "file changed as we read it"
    assert r.returncode == 0, r.stdout + r.stderr
    assert (out / "SHA256SUMS").is_file() and (out / "RESTORE.md").is_file()


@pytest.mark.parametrize("rc", ["1", "2", "127"])
def test_empty_rootfs_archive_is_fatal(backup, rc):
    r, out = backup(FAKE_TAR_EMPTY=rc)
    assert r.returncode != 0
    assert not (out / "SHA256SUMS").exists()
    assert "unrecognized option" in r.stdout + r.stderr


def test_fatal_tar_status_is_not_ignored(backup):
    r, _ = backup(FAKE_TAR_RC="2")
    assert r.returncode != 0


@pytest.mark.parametrize("mode", ["metadata", "full"])
def test_missing_partition_table_is_reported(backup, mode):
    r, _ = backup(FAKE_NO_SFDISK="1", MODE=mode)
    assert r.returncode != 0
    assert "partition table" in r.stderr and "[OK]" not in r.stdout


def test_partial_metadata_keeps_captured_text(backup):
    r, out = backup(FAKE_META_RC="1", MODE="metadata")
    text = (out / "metadata.txt").read_text()
    assert "captured metadata" in text and "partial" in text
    assert r.returncode != 0


def test_restore_guide_never_extracts_over_the_host_root(backup):
    r, out = backup()
    guide = (out / "RESTORE.md").read_text()
    host, printer = guide.split("## B.")
    assert "cd /" not in guide
    extract = [l for l in host.splitlines() if "tar " in l and "-x" in l]
    assert extract and all("-C /mnt/qidi-root" in l and "mountpoint -q /mnt/qidi-root" in l for l in extract)
    assert "ONLY" in printer and "-C / " in printer
    assert "mmcblk9p6" in guide and "lsblk" in host
