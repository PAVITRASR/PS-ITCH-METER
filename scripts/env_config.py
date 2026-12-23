"""Shared environment configuration loader for Python ingestion scripts."""

import os
import sys
from pathlib import Path
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
ENV_CANDIDATES = (
    REPO_ROOT / ".env",
    REPO_ROOT / ".env.local",
    REPO_ROOT / "itch-meter-ui" / ".env.local",
)


def configure_utf8_stdio() -> None:
    """Safely configure UTF-8 stdout/stderr replacement handling on Windows consoles."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass


def load_local_env_files() -> list[Path]:
    """Load key=value pairs from local env files without overwriting existing os.environ."""
    loaded_files: list[Path] = []
    for env_path in ENV_CANDIDATES:
        if not env_path.is_file():
            continue
        loaded_files.append(env_path)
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
    return loaded_files


def _format_env_sources(loaded_files: list[Path]) -> str:
    if not loaded_files:
        return "process env only"
    formatted: list[str] = []
    for path in loaded_files:
        try:
            formatted.append(path.relative_to(REPO_ROOT).as_posix())
        except ValueError:
            formatted.append(str(path))
    return ", ".join(formatted)


def load_required_env(required_keys: tuple[str, ...]) -> dict[str, str]:
    """Load local env files and validate that all required variables are non-empty."""
    configure_utf8_stdio()
    loaded_files = load_local_env_files()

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

    supabase_host = None
    if "SUPABASE_URL" in values:
        parsed = urlparse(values["SUPABASE_URL"])
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise RuntimeError("Invalid SUPABASE_URL: expected an http(s) URL.")
        supabase_host = parsed.netloc

    env_summary = _format_env_sources(loaded_files)
    if supabase_host:
        print(f"Environment initialized (supabase_host={supabase_host}; env_files={env_summary})")
    else:
        print(f"Environment initialized (env_files={env_summary})")

    return values
