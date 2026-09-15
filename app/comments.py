"""Personal chapter-anchored text comments, independent of Codex and Python."""
import re
from fastapi import HTTPException,Request
from pydantic import BaseModel,ConfigDict,Field
from typing import Literal
from .content import safe_path


class Anchor(BaseModel):
    model_config=ConfigDict(extra='forbid',allow_inf_nan=False)
    version:Literal[1]=1
    block_id:str=Field(default='',max_length=300)
    index:int=Field(ge=0,le=100000)
    quote:str=Field(default='',max_length=180)
    edge:Literal['before','inside','after']
    dy:float=Field(ge=-1000,le=1000)
    ratio:float=Field(ge=0,le=1)
    x:float=Field(ge=-1,le=2)
    fallback_y:float=Field(ge=0,le=1)


class CommentBody(BaseModel):
    model_config=ConfigDict(extra='forbid')
    book:str=Field(max_length=150)
    chapter:str=Field(max_length=1200)
    text:str=Field(min_length=1,max_length=8000)
    anchor:Anchor
    revision:int|None=Field(default=None,ge=1)


class CommentState(BaseModel):
    model_config=ConfigDict(extra='forbid')
    revision:int=Field(ge=1)
    deleted:bool


def install_comments(app,store,owner,protect,book_record):
    def path(value):
        try:return safe_path(value)
        except ValueError as e:raise HTTPException(400,str(e))
    def key(value):
        if not re.fullmatch('[0-9a-f]{32}',value):raise HTTPException(404,'便签不存在。')
        return value

    @app.get('/_assist/comments/status')
    async def comment_status(request:Request):
        return {'ready':True}

    @app.get('/_assist/comments')
    async def comments(request:Request,book:str,chapter:str,deleted:bool=False):
        book_record(book)
        return store.comments(owner,book,path(chapter),deleted)

    @app.post('/_assist/comments/{comment_id}')
    async def save(comment_id:str,body:CommentBody,request:Request):
        protect(request);key(comment_id);book_record(body.book)
        text=body.text.strip()
        if not text:raise HTTPException(400,'请输入便签内容。')
        try:return store.save_comment(comment_id,owner,body.book,path(body.chapter),text,body.anchor.model_dump(),body.revision)
        except ValueError as e:raise HTTPException(409,str(e))

    @app.post('/_assist/comments/{comment_id}/state')
    async def set_state(comment_id:str,body:CommentState,request:Request):
        protect(request);key(comment_id)
        if not store.comment(comment_id,owner):raise HTTPException(404,'便签不存在。')
        try:return store.set_comment_deleted(comment_id,owner,body.revision,body.deleted)
        except ValueError as e:raise HTTPException(409,str(e))
