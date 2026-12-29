"""Exercise the installer with a synthetic build and isolated home directory."""

import errno
import runpy
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


class InstallTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.script = self.root / "scripts/install.py"
        self.script.parent.mkdir()
        shutil.copyfile(
            Path(__file__).resolve().parents[1] / "scripts/install.py", self.script
        )
        source = self.root / "build/Creator Micro AI.app"
        source.mkdir(parents=True)
        (source / "payload").write_text("new")
        self.destination = self.root / "Applications" / source.name

    def install(self):
        with (
            patch("sys.platform", "darwin"),
            patch.object(Path, "home", return_value=self.root),
            patch("subprocess.run") as run,
        ):
            run.return_value.returncode = 1  # No conflicting processes.
            runpy.run_path(str(self.script))

    def test_partial_copy_leaves_no_bundle_or_staging_and_retry_succeeds(self):
        def fail_copy(source, target):
            target.mkdir()
            (target / "partial").write_text("incomplete")
            raise OSError(errno.ENOSPC, "No space left on device")

        with patch("shutil.copytree", fail_copy), self.assertRaises(OSError) as error:
            self.install()
        self.assertEqual(error.exception.errno, errno.ENOSPC)
        self.assertEqual(list(self.destination.parent.iterdir()), [])

        self.install()
        self.assertEqual(list(self.destination.parent.iterdir()), [self.destination])
        self.assertEqual((self.destination / "payload").read_text(), "new")

    def test_existing_installation_is_preserved(self):
        self.destination.mkdir(parents=True)
        original = self.destination / "payload"
        original.write_text("original")
        with self.assertRaisesRegex(SystemExit, "An installation already exists"):
            self.install()
        self.assertEqual(original.read_text(), "original")
        self.assertEqual(list(self.destination.parent.iterdir()), [self.destination])

    def test_interrupt_during_rename_cleans_staging(self):
        with (
            patch("os.replace", side_effect=KeyboardInterrupt),
            self.assertRaises(KeyboardInterrupt),
        ):
            self.install()
        self.assertEqual(list(self.destination.parent.iterdir()), [])

    def test_dangling_symlink_created_during_copy_is_preserved(self):
        copytree = shutil.copytree

        def copy_then_link(source, target):
            copytree(source, target)
            self.destination.symlink_to("missing")

        with (
            patch("shutil.copytree", copy_then_link),
            self.assertRaisesRegex(SystemExit, "An installation already exists"),
        ):
            self.install()
        self.assertEqual(self.destination.readlink(), Path("missing"))
        self.assertEqual(list(self.destination.parent.iterdir()), [self.destination])
