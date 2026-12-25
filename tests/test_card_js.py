"""Runs the Node harness for installer/fluidd/qidi_box_dryer.js guards."""
from __future__ import annotations

import os
import shutil
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HARNESS = os.path.join(ROOT, "tests", "card_harness.js")


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_card_guards_harness():
    r = subprocess.run(["node", HARNESS], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "all assertions passed" in r.stdout
