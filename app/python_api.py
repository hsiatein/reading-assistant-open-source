"""The assistant forwards validated same-origin requests to the private Unix socket."""
import os
import re
import httpx
from fastapi import HTTPException


class PythonRunner:
    async def request(self, method, path, body=None):
        transport = httpx.AsyncHTTPTransport(uds=os.getenv('PYTHON_RUNNER_SOCKET','/control/python.sock'))
        try:
            async with httpx.AsyncClient(transport=transport, base_url='http://runner', timeout=16, trust_env=False) as client:
                response = await client.request(method,path,json=body)
        except httpx.HTTPError:
            raise HTTPException(503,'Python 执行服务暂时不可用，请稍后重试。')
        if not response.is_success:
            try: detail = response.json().get('detail')
            except ValueError: detail = None
            raise HTTPException(response.status_code if response.status_code in [400,404,409,422,429] else 502,
                                detail if isinstance(detail,str) else 'Python 请求无效或执行服务暂时不可用。')
        return response.json()

    @staticmethod
    def session_key(key):
        if not re.fullmatch(r'[0-9a-f]{32}',key):raise HTTPException(404,'调试会话不存在。')
        return key
