import pytest

from bussola.ai.text import restored_line_breaks


@pytest.mark.parametrize(
    ("text", "restored"),
    [
        (r"First.\n\nSecond.", "First.\n\nSecond."),
        (r"Fixed:\n- one\n- two", "Fixed:\n- one\n- two"),
        (r"Say \"hi\".\n\n```py\nx = 1\n```", 'Say "hi".\n\n```py\nx = 1\n```'),
    ],
)
def test_line_breaks_escaped_twice_are_restored(text: str, restored: str) -> None:
    assert restored_line_breaks(text) == restored


@pytest.mark.parametrize(
    "text",
    [
        "Plain text.",
        r"Split on `\n` before parsing.",
        "Join them with `\\n\\n`.\n\nThen parse.",
        r'Use "\n\n" as the separator.',
        r"Match \d+\n\n first.",
    ],
)
def test_line_breaks_that_are_part_of_the_text_are_kept(text: str) -> None:
    assert restored_line_breaks(text) == text
