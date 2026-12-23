#!/usr/bin/env python3
"""Run a command using renewable credentials from the authenticated AWS CLI."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def main() -> int:
    """Bridge an AWS login profile to SDKs supporting credential_process."""
    if len(sys.argv) < 2:
        print("usage: with_aws_login.py COMMAND [ARGS...]", file=sys.stderr)
        return 2
    aws = shutil.which("aws")
    if not aws:
        print("AWS CLI is required", file=sys.stderr)
        return 2

    profile = os.environ.get("AWS_PROFILE") or os.environ.get("AWS_DEFAULT_PROFILE") or "default"
    source = Path(os.environ.get("AWS_CONFIG_FILE", str(Path.home() / ".aws" / "config")))
    if not source.is_file():
        print("AWS config file missing; run aws login first", file=sys.stderr)
        return 2

    with tempfile.TemporaryDirectory(prefix="codesign-aws-login-") as directory:
        config = Path(directory) / "config"
        bridge_profile = "codesign-login-bridge-" + Path(directory).name.rsplit("-", 1)[-1]
        exporter = Path(directory) / "export-credentials"
        arguments = [aws, "configure", "export-credentials", "--format", "process", "--profile", profile]
        exporter.write_text(f"#!/usr/bin/env python3\nimport os\nos.execv({aws!r}, {arguments!r})\n")
        exporter.chmod(0o700)
        command = str(exporter)
        config.write_text(source.read_text() + f"\n[profile {bridge_profile}]\ncredential_process = {command}\n")
        config.chmod(0o600)

        environment = os.environ.copy()
        for key in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_SECURITY_TOKEN"):
            environment.pop(key, None)
        environment.update(AWS_PROFILE=bridge_profile, AWS_DEFAULT_PROFILE=bridge_profile, AWS_CONFIG_FILE=str(config))
        return subprocess.run(sys.argv[1:], env=environment, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
