import asyncio
from pygdbmi.gdbmiparser import parse_response

class GDB:
    def __init__(self,process,on_stop):
        self.process=process;self.on_stop=on_stop;self.next=0;self.pending={};self.task=asyncio.create_task(self.read())
    async def read(self):
        try:
            while line:=await self.process.stdout.readline():
                try:item=parse_response(line.decode('utf-8','replace').strip())
                except Exception:continue
                token=item.get('token')
                if item.get('type')=='result' and token in self.pending:
                    f=self.pending.pop(token)
                    if not f.done():f.set_result(item)
                elif item.get('type')=='notify' and item.get('message')=='stopped':
                    asyncio.create_task(self.on_stop(item.get('payload') or {}))
        finally:
            for f in self.pending.values():
                if not f.done():f.set_exception(RuntimeError('GDB 已退出'))
            self.pending.clear()
    async def command(self,text):
        self.next+=1;token=self.next;future=asyncio.get_running_loop().create_future();self.pending[token]=future
        self.process.stdin.write(f'{token}{text}\n'.encode());await self.process.stdin.drain()
        try:result=await asyncio.wait_for(future,12)
        finally:self.pending.pop(token,None)
        if result.get('message')=='error':raise RuntimeError((result.get('payload') or {}).get('msg','GDB 请求失败'))
        return result.get('payload') or {}
