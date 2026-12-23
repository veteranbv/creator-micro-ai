"""Run release.main on the controlling terminal with only synthetic commands."""
import fcntl
import importlib.util
import pathlib
import signal
import sys
import termios
import time
from unittest.mock import patch

LOG = sys.argv[1]
RECORD = "import sys, time; time.sleep(0.3); print(sys.argv[2], file=open(sys.argv[1], 'a'))"
SPEC = importlib.util.spec_from_file_location("release", pathlib.Path(__file__).resolve().parents[1] / "scripts/release.py")
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)
real_run = vars(release)["run"]


def record(label, *_args, **_options):
    return real_run(label, sys.executable, "-c", RECORD, LOG, label)


def hold_keychain(config, *_args):
    with release.unlocked_keychain(config, "synthetic"):
        record("Holding")
        time.sleep(5)


fcntl.ioctl(0, termios.TIOCSCTTY, 0)
if "ignore-hangup" in sys.argv:
    # nohup starts its command in this state.
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
sys.argv[1:] = ["--revision", "fixture"]
with (patch.object(release, "run", record), patch.object(release, "release", hold_keychain),
      patch.object(release, "settings", lambda _path: {"keychain": "fixture"}),
      patch.object(sys, "platform", "darwin")):
    status = release.main()
sys.exit(status)
