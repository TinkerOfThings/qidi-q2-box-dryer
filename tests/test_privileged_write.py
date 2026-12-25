"""privileged_write must reach its sudo fallback when the directory is not writable."""
from __future__ import annotations

import os
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "installer", "fluidd"))
import patch_fluidd_box as pfb  # noqa: E402


@pytest.mark.skipif(os.geteuid() == 0, reason="root ignores directory permissions")
def test_unwritable_directory_falls_back_to_sudo(tmp_path, monkeypatch):
    d = tmp_path / "assets"
    d.mkdir()
    dst = d / "bundle.js"
    dst.write_text("old")
    d.chmod(0o555)
    calls = []

    def fake_sudo(args):  # what root could do: write despite the directory mode
        calls.append(args[0])
        d.chmod(0o755)
        subprocess.run(args, check=True)
        d.chmod(0o555)

    monkeypatch.setattr(pfb, "sudo", fake_sudo)
    try:
        pfb.privileged_write(str(dst), "new")
    finally:
        d.chmod(0o755)
    assert calls
    assert dst.read_text() == "new"
    assert os.listdir(d) == ["bundle.js"]


def test_no_descriptor_leak(tmp_path):
    before = len(os.listdir("/proc/self/fd"))
    for _ in range(5):
        pfb.privileged_write(str(tmp_path / "f.js"), "x")
    assert len(os.listdir("/proc/self/fd")) == before
