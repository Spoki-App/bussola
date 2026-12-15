from bussola.lru import LruCache


def test_the_least_recently_used_value_is_dropped_first() -> None:
    cache: LruCache[str, int] = LruCache(2)
    computed: list[str] = []

    def value(key: str) -> int:
        computed.append(key)
        return len(computed)

    cache.get_or_compute("a", lambda: value("a"))
    cache.get_or_compute("b", lambda: value("b"))
    cache.get_or_compute("a", lambda: value("a"))
    cache.get_or_compute("c", lambda: value("c"))

    assert cache.get_or_compute("a", lambda: value("a")) == 1
    assert cache.get_or_compute("b", lambda: value("b")) == 4
    assert computed == ["a", "b", "c", "b"]
    assert len(cache) == 2
