"""Paper formats are persisted independently of the author and attachments."""
from typing import Literal

PostKind = Literal['markdown', 'typst', 'jsxgraph']

def validate_format(text, kind):
    if kind not in ('markdown', 'typst', 'jsxgraph'):
        raise ValueError('纸条格式须为 Typst、Markdown 或数学画板。')
    if kind == 'jsxgraph':
        from .math_board import parse_graph
        parse_graph(text)
    if kind == 'typst' and len(text) > 60000:
        raise ValueError('Typst 纸条最多 60000 字符，请拆成多张纸条。')
    return kind
