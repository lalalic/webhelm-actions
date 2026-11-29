import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
import subprocess
import shutil
import json
from unittest.mock import patch
from email.message import Message

spec = importlib.util.spec_from_file_location(
    "research_media", Path(__file__).resolve().parents[1] / "scripts/research-media.py")
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)


class Response(io.BytesIO):
    def __init__(self, data=b"media bytes", mime="video/mp4", status=200, length=None):
        super().__init__(data)
        self.headers = Message()
        self.headers["Content-Type"] = mime
        self.headers["Content-Length"] = str(len(data) if length is None else length)
        self.status = status


class DirectMediaTest(unittest.TestCase):
    url = "https://media.xhscdn.com/test.mp4"

    def test_rejects_non_media_urls_before_request(self):
        for url in ("https://www.xiaohongshu.com/explore/abc",
                    "blob:https://www.xiaohongshu.com/abc",
                    "https://media.xhscdn.com.evil.example/test.mp4",
                    "https://user@media.xhscdn.com/a",
                    "http://media.xhscdn.com/a",
                    "https://media.xhscdn.com:1234/a"):
            with self.subTest(url=url):
                self.assertFalse(media.authorized_url(url))

    def test_complete_direct_media_download(self):
        with tempfile.TemporaryDirectory() as d, patch.object(media, "build_opener") as build:
            path = Path(d) / "video.media"
            build.return_value.open.return_value = Response()
            media.download_media(self.url, path)
            self.assertEqual(path.read_bytes(), b"media bytes")
            self.assertFalse(path.with_suffix(".part").exists())

    def test_refuses_non_media_or_incomplete_responses(self):
        for response in (Response(mime="text/html"), Response(status=206),
                         Response(length=100), Response(data=b"")):
            with tempfile.TemporaryDirectory() as d, patch.object(media, "build_opener") as build:
                path = Path(d) / "video.media"
                build.return_value.open.return_value = response
                with self.assertRaises(media.ResearchError):
                    media.download_media(self.url, path)
                self.assertFalse(path.exists())
                self.assertFalse(path.with_suffix(".part").exists())

    def test_reject_redirect(self):
        with self.assertRaises(media.ResearchError):
            media.RejectRedirect().redirect_request(None, None, 302, "", {}, "https://example.com/")


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"),
                     "FFmpeg tools not installed")
class LocalMediaProbeIntegrationTest(unittest.TestCase):
    """Self-generated offline media; no XHS site, network, or protected assets."""

    def test_probe_original_synthetic_mp4_and_audio_track(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            source = root / "original.mp4"
            wave = root / "audio.wav"
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "color=c=red:s=160x90:r=5:d=2",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-map", "0:v:0", "-map", "1:a:0", "-c:v", "mpeg4",
                "-c:a", "aac", "-shortest", str(source)
            ], check=True, capture_output=True, timeout=30)
            duration, streams = media.probe(source)
            self.assertGreater(duration, 1.0)
            self.assertLess(duration, 3.0)
            self.assertEqual(streams, {"audio", "video"})
            media.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                "-i", str(source), "-map", "0:a:0", "-vn", "-ac", "1",
                "-ar", "16000", "-c:a", "pcm_s16le", str(wave)
            ], "local_audio_extract", 30)
            audio_duration, audio_streams = media.probe(wave)
            self.assertEqual(audio_streams, {"audio"})
            self.assertAlmostEqual(audio_duration, duration, delta=0.3)

    def test_download_only_local_file_skips_stt_and_returns_verified_receipt(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            source = root / "synthetic.mp4"
            output = root / "output"
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=5:d=1",
                "-c:v", "mpeg4", str(source)
            ], check=True, capture_output=True, timeout=30)
            r = subprocess.run([
                "python3", str(Path(__file__).resolve().parents[1] / "scripts/research-media.py"),
                "--input", str(source), "--download-only", "--output-dir", str(output)
            ], capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode,0,r.stderr)
            receipt=json.loads((output / "receipt.json").read_text())
            self.assertEqual(receipt["transcription"],"not_requested")
            self.assertTrue(receipt["video_stream"])
            self.assertFalse(receipt["audio_stream"])
            self.assertFalse((output / "audio.json").exists())

    def test_rejects_silent_video_as_transcription_input(self):
        with tempfile.TemporaryDirectory() as d:
            source = Path(d) / "silent.mp4"
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=5:d=1",
                "-c:v", "mpeg4", str(source)
            ], check=True, capture_output=True, timeout=30)
            duration, streams = media.probe(source, required="video")
            self.assertGreater(duration, 0)
            self.assertEqual(streams, {"video"})
            with self.assertRaisesRegex(media.ResearchError,
                                        "required stream or duration unavailable"):
                media.probe(source, required="audio")

    def test_merge_separate_offline_video_and_audio_tracks(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            video, audio, merged = (root / filename for filename in
                                    ("video.mp4", "audio.m4a", "merged.mp4"))
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "color=c=green:s=160x90:r=5:d=2",
                "-c:v", "mpeg4", str(video)
            ], check=True, capture_output=True, timeout=30)
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "sine=frequency=600:duration=2",
                "-c:a", "aac", str(audio)
            ], check=True, capture_output=True, timeout=30)
            vd, vs = media.probe(video, required="video")
            ad, astreams = media.probe(audio, required="audio")
            self.assertEqual(vs, {"video"})
            self.assertEqual(astreams, {"audio"})
            self.assertAlmostEqual(vd, ad, delta=0.1)
            media.run([
                "ffmpeg", "-nostdin", "-v", "error", "-i", str(video),
                "-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
                "-c", "copy", str(merged)
            ], "merge", 30)
            md, ms = media.probe(merged, required="audio")
            self.assertGreater(md, 1)
            self.assertEqual(ms, {"video", "audio"})


if __name__ == "__main__":
    unittest.main()
