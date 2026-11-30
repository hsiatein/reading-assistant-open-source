"""The assistant forwards validated same-origin requests to the private Unix socket."""
import os
import re
import httpx
from fastapi import HTTPException


class PythonRunner:
    def __init__(self, socket_env='PYTHON_RUNNER_SOCKET', default_socket='/control/python.sock', language='Python', timeout=16):
        self.socket_env, self.default_socket, self.language, self.timeout = socket_env, default_socket, language, timeout

    async def request(self, method, path, body=None, raw=False):
        endpoint = os.getenv(self.socket_env.replace('_SOCKET','_URL'),'').rstrip('/')
        if not endpoint and os.getenv('ASSIST_REMOTE_EXECUTION_ONLY')=='1':
            raise HTTPException(503,self.language+' 未配置本机执行服务；NAS 不执行代码。')
        transport = httpx.AsyncHTTPTransport() if endpoint else httpx.AsyncHTTPTransport(uds=os.getenv(self.socket_env,self.default_socket))
        try:
            async with httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(self.timeout,connect=3,pool=5), trust_env=False) as client:
                response = await client.request(method,(endpoint or 'http://runner')+path,json=body,headers={'X-Book-Assistant':'1'})
        except httpx.HTTPError:
            raise HTTPException(503,self.language+' 执行服务暂时不可用，请稍后重试。')
        if not response.is_success:
            try: detail = response.json().get('detail')
            except ValueError: detail = None
            raise HTTPException(response.status_code if response.status_code in [400,404,409,422,429] else 502,
                                detail if isinstance(detail,str) else self.language+' 请求无效或执行服务暂时不可用。')
        return response.content if raw else response.json()

    @staticmethod
    def session_key(key):
        if not re.fullmatch(r'[0-9a-f]{32}',key):raise HTTPException(404,'调试会话不存在。')
        return key
