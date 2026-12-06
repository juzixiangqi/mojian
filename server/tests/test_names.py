from __future__ import annotations

from app.services.names import is_one_char_homophone_variant


def test_homophone_one_char_variant():
    assert is_one_char_homophone_variant("沈砚", "沈研")
    assert is_one_char_homophone_variant("沈砚", "沈彦")
    assert is_one_char_homophone_variant("林砚", "林研")


def test_not_variant_when_more_than_one_char_differs():
    assert not is_one_char_homophone_variant("林砚", "沈砚")
    assert not is_one_char_homophone_variant("沈砚", "沈青")
    assert not is_one_char_homophone_variant("沈砚", "沈砚之")
    assert not is_one_char_homophone_variant("沈砚", "沈砚")
    assert not is_one_char_homophone_variant("", "沈砚")
