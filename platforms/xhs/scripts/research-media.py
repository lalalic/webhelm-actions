#!/usr/bin/env python3
"""Private Worknode research processing for an authorized media input.

Run this CLI on Worknode; never run it inside the browser Action. It does
not use browser cookies, hidden site APIs, or browser stream interception.
"""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit
import tempfile


class ResearchError(Exception):
    pass


def run(args, stage, timeout):
    try:
        result = subprocess.run(args, capture_output=True, text=True,
                                timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ResearchError(f"{stage}: {type(exc).__name__}") from None
    if result.returncode:
        # Downloader errors can contain signed URLs. Do not echo raw stderr.
        raise ResearchError(f"{stage}: exit {result.returncode}")
    return result.stdout


def authorized_url(url):
    try:
        u = urlsplit(url)
        host = u.hostname or ""
        return (u.scheme == "https" and not u.username and not u.password
                and u.port in (None, 443) and
                (host == "www.xiaohongshu.com" or
                 host.endswith(".xhscdn.com")))
    except ValueError:
        return False


def probe(path):
    try:
        result = json.loads(run([
            "ffprobe", "-v", "error", "-show_entries",
            "format=duration:stream=codec_type", "-of", "json", str(path)
        ], "probe", 60))
        duration = float(result["format"]["duration"])
        streams = {s["codec_type"] for s in result["streams"]}
        if not math.isfinite(duration) or duration <= 0 or "audio" not in streams:
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        raise ResearchError("probe: no verified audio stream or duration") from None
    return duration, streams


def main():
    p = argparse.ArgumentParser(description=__doc__)
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--input", type=Path, help="Existing authorized local media")
    src.add_argument("--url-file", type=Path,
                     help="Private file containing one authorized HTTPS XHS media/post URL")
    p.add_argument("--output-dir", type=Path, required=True,
                   help="New private directory outside source Git")
    p.add_argument("--model", choices=["tiny", "base", "small", "medium",
                                      "large-v3-turbo"], default="tiny")
    p.add_argument("--language", choices=["zh", "en", "yue"], default="zh")
    a = p.parse_args()
    try:
        if a.input is not None and not a.input.is_file():
            raise ResearchError("input: local media file unavailable")
        url = None
        if a.url_file:
            url = a.url_file.read_text(encoding="utf-8").strip()
            if not authorized_url(url) or "\n" in url or "\r" in url:
                raise ResearchError("input: expected one authorized HTTPS XHS URL")
        a.output_dir = a.output_dir.expanduser().resolve()
        if a.output_dir.exists():
            raise ResearchError("output-dir: must be a new directory")
        # Refuse to store copied third-party material under a source checkout.
        if any((parent / ".git").exists() for parent in a.output_dir.parents):
            raise ResearchError("output-dir: must be outside source Git")
        a.output_dir.mkdir(mode=0o700, parents=True)
        media = a.input.resolve() if a.input else None
        if url:
            # Use a private temporary batch file, not URL-bearing command lines
            # or output logs. No login/cookie extraction or extractor workarounds.
            with tempfile.TemporaryDirectory(prefix="xhs-url-") as tmp:
                url_file = Path(tmp) / "source.txt"
                url_file.write_text(url + "\n", encoding="utf-8")
                url_file.chmod(0o600)
                run(["yt-dlp", "--ignore-config", "--no-playlist", "--no-progress",
                     "--socket-timeout", "15", "--retries", "0",
                     "--merge-output-format", "mp4", "-o",
                     str(a.output_dir / "media.%(ext)s"), "--batch-file",
                     str(url_file)], "download", 600)
            candidates = [f for f in a.output_dir.glob("media.*")
                          if f.is_file() and f.suffix not in (".part", ".ytdl")]
            if len(candidates) != 1:
                raise ResearchError("download: expected one completed media file")
            media = candidates[0]
        duration, streams = probe(media)
        audio = a.output_dir / "audio.wav"
        run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(media),
             "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000",
             "-c:a", "pcm_s16le", str(audio)], "audio_extract", 600)
        audio_duration, _ = probe(audio)
        run(["uvx", "--from", "openai-whisper", "whisper", str(audio),
             "--model", a.model, "--language", a.language, "--task",
             "transcribe", "--device", "cpu", "--fp16", "False",
             "--output_format", "json", "--output_dir", str(a.output_dir)],
            "stt", 7200)
        transcript = json.loads((a.output_dir / "audio.json").read_text())
        segments = transcript.get("segments", [])
        valid = (isinstance(segments, list) and all(
            isinstance(s.get("text"), str) and
            0 <= float(s["start"]) <= float(s["end"]) <= audio_duration + 1
            for s in segments))
        if not valid:
            raise ResearchError("stt: invalid timestamp evidence")
        if not segments or not str(transcript.get("text", "")).strip():
            raise ResearchError("stt: no speech transcribed")
        receipt = {"status": "complete", "source": "download" if url else "local_file",
                   "duration_seconds": round(duration, 3),
                   "audio_duration_seconds": round(audio_duration, 3),
                   "video_stream": "video" in streams, "model": a.model,
                   "language": a.language, "segments": len(segments),
                   "transcript": "audio.json"}
        (a.output_dir / "receipt.json").write_text(json.dumps(receipt, indent=2))
        print(json.dumps(receipt))
        return 0
    except (ResearchError, OSError, ValueError, KeyError, TypeError) as exc:
        reason = str(exc) if isinstance(exc, ResearchError) else type(exc).__name__
        print(json.dumps({"status": "blocked", "reason": reason}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
