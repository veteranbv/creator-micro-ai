"""Install a built app without launching it or changing system permissions."""

import os
import pathlib
import shutil
import subprocess
import sys
import tempfile


def require_absent(destination):
    if destination.exists() or destination.is_symlink():
        sys.exit(
            "An installation already exists. Keep a recovery copy and remove it "
            "from this destination before installing an update."
        )


root = pathlib.Path(__file__).resolve().parents[1]
source = root / "build" / "Creator Micro AI.app"
destination = pathlib.Path.home() / "Applications" / source.name
if sys.platform != "darwin" or not source.is_dir():
    sys.exit("Build the app on macOS first with bash scripts/build.sh.")
for process in ("CreatorMicroAI", "WorkLouderFocusHelper"):
    result = subprocess.run(
        ["pgrep", "-x", process], stdout=subprocess.DEVNULL, check=False
    )
    if result.returncode == 0:
        sys.exit("Quit conflicting controller helpers before installing.")
require_absent(destination)
subprocess.run(["codesign", "--verify", "--deep", "--strict", str(source)], check=True)
destination.parent.mkdir(parents=True, exist_ok=True)
staging = tempfile.mkdtemp(prefix=".creator-micro-", dir=destination.parent)
try:
    staged_app = pathlib.Path(staging) / source.name
    shutil.copytree(source, staged_app)
    require_absent(destination)
    os.replace(staged_app, destination)
finally:
    shutil.rmtree(staging)
print(f"Installed: {destination}")
print(
    "Not launched. Open this app and grant Accessibility and Input Monitoring to the installed copy. See docs/setup.md."
)
