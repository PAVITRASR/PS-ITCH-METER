"""Shared environment configuration loader for Python ingestion scripts."""

import os
from pathlib import Path
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
ENV_CANDIDATES = (
    REPO_ROOT / ".env",
    REPO_ROOT / ".env.local",
    REPO_ROOT / "itch-meter-ui" / ".env.local",
)


def load_local_env_files() -> None:
    """Load key=value pairs from local env files without overwriting existing os.environ."""
    for env_path in ENV_CANDIDATES:
        if not env_path.is_file():
            continue
        with env_path.open("r", encoding="utf-8") as handle:
            for raw_line in handle:
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[len("export "):].strip()
                if "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
                    value = value[1:-1]
                if key and key not in os.environ:
                    os.environ[key] = value


def load_required_env(required_keys: tuple[str, ...]) -> dict[str, str]:
    """Load local env files and validate that all required variables are non-empty."""
    load_local_env_files()

    values: dict[str, str] = {}
    missing: list[str] = []

    for key in required_keys:
        val = os.environ.get(key, "").strip()
        if not val:
            missing.append(key)
        else:
            values[key] = val

    if missing:
        raise RuntimeError(
            "Missing required environment variable(s): "
            + ", ".join(missing)
            + ". Define them in your environment or root .env/.env.local (see .env.example)."
        )

    if "SUPABASE_URL" in values:
        parsed = urlparse(values["SUPABASE_URL"])
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise RuntimeError("Invalid SUPABASE_URL: expected an http(s) URL.")

    return values
