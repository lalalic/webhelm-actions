import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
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


if __name__ == "__main__":
    unittest.main()
