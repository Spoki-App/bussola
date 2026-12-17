import json
import re

ESCAPED_BREAK = re.compile(r"\\n(?:\\n|\s*(?:[-*>]|#{1,6}|\d+\.)\s|\s*```)")


def restored_line_breaks(text: str) -> str:
    if "\n" in text or ESCAPED_BREAK.search(text) is None:
        return text
    try:
        return str(json.loads(f'"{text}"'))
    except json.JSONDecodeError:
        return text
