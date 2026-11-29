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
from urllib.request import Request, HTTPRedirectHandler, build_opener
from urllib.error import URLError, HTTPError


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
                and u.port in (None, 443) and host.endswith(".xhscdn.com"))
    except ValueError:
        return False


class RejectRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ResearchError("download: redirect not followed")


def download_media(url, path, limit=1024 * 1024 * 1024):
    if not authorized_url(url):
        raise ResearchError("download: expected direct authorized HTTPS media URL")
    temp = path.with_suffix(".part")
    try:
        with build_opener(RejectRedirect()).open(
            Request(url, headers={"Accept": "video/*, audio/*, application/octet-stream"}),
            timeout=30
        ) as response:
            content_type = response.headers.get_content_type()
            if not (content_type.startswith(("video/", "audio/")) or
                    content_type == "application/octet-stream"):
                raise ResearchError("download: response is not a media file")
            if int(response.headers.get("Content-Length", "0")) > limit:
                raise ResearchError("download: file too large")
            if response.status != 200:
                raise ResearchError("download: expected complete media response")
            size = 0
            with temp.open("xb") as out:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > limit:
                        raise ResearchError("download: file too large")
                    out.write(chunk)
            if not size:
                raise ResearchError("download: empty response")
            expected = int(response.headers.get("Content-Length", "0"))
            if expected and size != expected:
                raise ResearchError("download: incomplete response")
        temp.rename(path)
    except (OSError, URLError, HTTPError, ValueError) as exc:
        raise ResearchError(f"download: {type(exc).__name__}") from None
    finally:
        temp.unlink(missing_ok=True)


def probe(path, required="audio"):
    try:
        result = json.loads(run([
            "ffprobe", "-v", "error", "-show_entries",
            "format=duration:stream=codec_type", "-of", "json", str(path)
        ], "probe", 60))
        duration = float(result["format"]["duration"])
        streams = {s["codec_type"] for s in result["streams"]}
        if not math.isfinite(duration) or duration <= 0 or required not in streams:
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        raise ResearchError("probe: required stream or duration unavailable") from None
    return duration, streams


def main():
    p = argparse.ArgumentParser(description=__doc__)
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--input", type=Path, help="Existing authorized local media")
    src.add_argument("--url-file", type=Path,
                     help="Private file containing one authorized direct HTTPS media URL")
    src.add_argument("--url-stdin", action="store_true",
                     help="Read one authorized direct HTTPS media URL from standard input")
    src.add_argument("--video", type=Path, help="Existing authorized video-only file")
    src.add_argument("--video-url-file", type=Path, help="Private direct video URL file")
    p.add_argument("--audio", type=Path, help="Existing authorized separate audio file")
    p.add_argument("--audio-url-file", type=Path, help="Private direct audio URL file")
    p.add_argument("--output-dir", type=Path, required=True,
                   help="New private directory outside source Git")
    p.add_argument("--max-bytes", type=int, default=1024 * 1024 * 1024,
                   help="Maximum downloaded bytes, up to 1 GiB")
    p.add_argument("--download-only", action="store_true",
                   help="Only download and verify video; do not run Whisper")
    p.add_argument("--model", choices=["tiny", "base", "small", "medium",
                                      "large-v3-turbo"], default="tiny")
    p.add_argument("--language", choices=["zh", "en", "yue"], default="zh")
    a = p.parse_args()
    try:
        if a.max_bytes <= 0 or a.max_bytes > 1024 * 1024 * 1024:
            raise ResearchError("max-bytes: expected 1..1073741824")
        separate = a.video is not None or a.video_url_file is not None
        if separate != bool(a.audio or a.audio_url_file) or (a.audio and a.audio_url_file):
            raise ResearchError("input: separate video requires exactly one separate audio source")
        a.output_dir = a.output_dir.expanduser().resolve()
        if a.output_dir.exists():
            raise ResearchError("output-dir: must be a new directory")
        if any((parent / ".git").exists() for parent in a.output_dir.parents):
            raise ResearchError("output-dir: must be outside source Git")
        a.output_dir.mkdir(mode=0o700, parents=True)

        def resolve_media(local, url_file, filename, from_stdin=False):
            if local is not None:
                if not local.is_file():
                    raise ResearchError("input: local media file unavailable")
                return local.resolve()
            url = (sys.stdin.read(8193) if from_stdin else url_file.read_text(encoding="utf-8")).strip()
            if len(url) > 8192:
                raise ResearchError("input: media URL exceeds limit")
            if not authorized_url(url) or "\n" in url or "\r" in url:
                raise ResearchError("input: expected one authorized direct HTTPS media URL")
            path = a.output_dir / filename
            download_media(url, path, a.max_bytes)
            return path

        if separate:
            video = resolve_media(a.video, a.video_url_file, "video.media")
            audio_source = resolve_media(a.audio, a.audio_url_file, "sound.media")
            vd, _ = probe(video, required="video")
            ad, _ = probe(audio_source)
            if abs(vd-ad) > max(1.0, vd*0.02):
                raise ResearchError("merge: track durations do not match")
            media = a.output_dir / "media.mp4"
            run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(video),
                 "-i", str(audio_source), "-map", "0:v:0", "-map", "1:a:0",
                 "-c", "copy", str(media)], "merge", 600)
        else:
            media = resolve_media(a.input, a.url_file, "media.mp4", a.url_stdin)
        duration, streams = probe(media, required="video" if a.download_only else "audio")
        if a.download_only:
            receipt = {"status": "complete", "source": "direct_download" if (a.url_file or a.url_stdin or a.video_url_file or a.audio_url_file) else "local_file",
                       "separate_tracks": separate, "duration_seconds": round(duration, 3),
                       "video_stream": "video" in streams, "audio_stream": "audio" in streams,
                       "bytes": media.stat().st_size, "file": media.name,
                       "transcription": "not_requested"}
            (a.output_dir / "receipt.json").write_text(json.dumps(receipt, indent=2))
            print(json.dumps(receipt))
            return 0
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
        receipt = {"status": "complete", "source": "direct_download" if (a.url_file or a.video_url_file or a.audio_url_file) else "local_file",
                   "separate_tracks": separate,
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
