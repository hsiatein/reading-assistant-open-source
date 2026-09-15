"""Render Markdown while preserving TeX byte-for-byte for the book's MathJax."""
import html,re
from markdown_it import MarkdownIt

def math_rule(state,silent):
    start=state.pos
    if state.src[start]!='$':return False
    delimiter='$$' if state.src.startswith('$$',start) else '$'
    pos=start+len(delimiter)
    while True:
        end=state.src.find(delimiter,pos)
        if end<0:return False
        backslashes=0;before=end-1
        while before>=0 and state.src[before]=='\\':backslashes+=1;before-=1
        if backslashes%2==0:break
        pos=end+len(delimiter)
    if not silent:
        token=state.push('book_math','',0);token.content=state.src[start:end+len(delimiter)]
    state.pos=end+len(delimiter);return True

def math_html(tokens,index,options,env):
    content=tokens[index].content
    if re.search(r'\\(?:href|url|html\w*|style|cssId|class|require)\b',content):
        return '<code>'+html.escape(content)+'</code>'
    return html.escape(content)

markdown=MarkdownIt('commonmark',{'html':False,'breaks':True}).disable('image').enable('table')
markdown.inline.ruler.before('escape','book_math',math_rule)
markdown.renderer.rules['book_math']=math_html

def render_answer(text):return markdown.render(text)
