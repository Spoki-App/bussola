import threading
from collections import OrderedDict

from bussola.forge.base import Asset

ASSET_CACHE_ENTRIES = 64
ASSET_CACHE_BYTES = 32 * 1024 * 1024


class AssetCache:
    def __init__(self, max_entries: int = ASSET_CACHE_ENTRIES, max_bytes: int = ASSET_CACHE_BYTES) -> None:
        self._max_entries = max_entries
        self._max_bytes = max_bytes
        self._lock = threading.Lock()
        self._assets: OrderedDict[str, Asset] = OrderedDict()
        self._bytes = 0

    @property
    def size(self) -> int:
        with self._lock:
            return self._bytes

    def get(self, url: str) -> Asset | None:
        with self._lock:
            asset = self._assets.get(url)
            if asset is not None:
                self._assets.move_to_end(url)
            return asset

    def put(self, url: str, asset: Asset) -> None:
        if len(asset.data) > self._max_bytes:
            return
        with self._lock:
            previous = self._assets.pop(url, None)
            if previous is not None:
                self._bytes -= len(previous.data)
            self._assets[url] = asset
            self._bytes += len(asset.data)
            while len(self._assets) > self._max_entries or self._bytes > self._max_bytes:
                _, evicted = self._assets.popitem(last=False)
                self._bytes -= len(evicted.data)
