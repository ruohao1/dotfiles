import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler

import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, GLib


ORIGIN = "public.linear.app"
CACHE = Path("data/linear-preview/avatars")
USER_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
MEDIA_TYPES = {"image/png", "image/jpeg", "image/webp"}
MAX_BYTES = 512 * 1024


def allowed_url(url):
    if not isinstance(url, str) or not url.isprintable() or "\\" in url or any(c.isspace() for c in url):
        return False
    try:
        target = urlsplit(url)
    except ValueError:
        return False
    return target.scheme == "https" and target.netloc == ORIGIN and not target.fragment


class AvatarRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if allowed_url(newurl):
            return super().redirect_request(req, fp, code, msg, headers, newurl)
        return None


def thumbnail_size(loader, width, height):
    scale = min(1, 96 / max(width, height))
    loader.set_size(max(1, round(width * scale)), max(1, round(height * scale)))


def cached_avatar(home, url):
    relative = CACHE / (hashlib.sha256(url.encode()).hexdigest() + ".png")
    target = home / relative
    if target.is_file() and not target.is_symlink():
        return relative.as_posix()
    try:
        with build_opener(AvatarRedirects()).open(url, timeout=4) as response:
            media_type = response.headers.get_content_type()
            if media_type not in MEDIA_TYPES:
                return None
            data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return None
        loader = GdkPixbuf.PixbufLoader.new_with_mime_type(media_type)
        loader.connect("size-prepared", thumbnail_size)
        loader.write(data)
        loader.close()
        with TemporaryDirectory(dir=target.parent) as temp:
            path = Path(temp, "avatar.png")
            loader.get_pixbuf().savev(str(path), "png", [], [])
            path.replace(target)
    except (OSError, ValueError, GLib.Error):
        return None
    return relative.as_posix()


def avatar_paths(instance, encoded):
    try:
        pairs = json.loads(encoded or "[]")
    except ValueError:
        return {}
    if not isinstance(pairs, list):
        return {}
    users = {}
    # shortcut: fetch up to 64 thumbnails per request; batch requests if larger teams need every avatar.
    for pair in pairs[:64]:
        if not isinstance(pair, list) or len(pair) != 2:
            continue
        user, url = pair
        if isinstance(user, str) and USER_ID.fullmatch(user) and allowed_url(url):
            users[user] = url
    if not users:
        return {}
    home = Path(instance)
    try:
        (home / CACHE).mkdir(mode=0o700, parents=True, exist_ok=True)
    except OSError:
        return {}
    urls = list(dict.fromkeys(users.values()))
    with ThreadPoolExecutor(max_workers=8) as pool:
        paths = dict(zip(urls, pool.map(lambda url: cached_avatar(home, url), urls)))
    return {user: paths[url] for user, url in users.items() if paths[url]}
