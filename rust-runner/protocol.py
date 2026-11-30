"""Bounded Content-Length transport shared by LSP and DAP."""
import asyncio
import json
import logging


class Protocol:
    def __init__(self, reader, writer, dap=False):
        self.reader, self.writer, self.dap = reader, writer, dap
        self.sequence = 0
        self.pending = {}
        self.events = asyncio.Queue(maxsize=128)
        self.task = asyncio.create_task(self.read())

    async def send(self, message):
        raw = json.dumps(message, ensure_ascii=False).encode()
        self.writer.write(f'Content-Length: {len(raw)}\r\n\r\n'.encode() + raw)
        await self.writer.drain()

    async def call(self, method, params=None, timeout=40):
        self.sequence += 1
        key = self.sequence
        future = asyncio.get_running_loop().create_future()
        self.pending[key] = future
        message = {'seq': key, 'type': 'request', 'command': method, 'arguments': params or {}} if self.dap else {
            'jsonrpc': '2.0', 'id': key, 'method': method, 'params': params or {}}
        try:
            await self.send(message)
            return await asyncio.wait_for(future, timeout)
        finally:
            self.pending.pop(key, None)

    async def notify(self, method, params):
        await self.send({'jsonrpc': '2.0', 'method': method, 'params': params})

    async def read(self):
        try:
            while True:
                header = await self.reader.readuntil(b'\r\n\r\n')
                if len(header) > 4096:
                    raise ValueError('oversized protocol header')
                fields = dict(line.split(b':', 1) for line in header.strip().split(b'\r\n'))
                length = int(fields[b'Content-Length'])
                if not 0 <= length <= 2 * 1024 * 1024:
                    raise ValueError('oversized protocol message')
                message = json.loads(await self.reader.readexactly(length))
                key = message.get('request_seq') if self.dap else message.get('id')
                if ('result' in message or 'error' in message or message.get('type') == 'response'):
                    future = self.pending.get(key)
                    if future and not future.done():
                        if message.get('error') or message.get('success') is False:
                            future.set_exception(ValueError(str(message.get('message') or message.get('error'))[:600]))
                        else:
                            future.set_result(message.get('body', {}) if self.dap else message.get('result'))
                elif not self.dap and 'id' in message and 'method' in message:
                    # No arbitrary editor commands or filesystem access requested by a server.
                    result = [None] * len(message.get('params', {}).get('items', [])) if message['method'] == 'workspace/configuration' else None
                    await self.send({'jsonrpc': '2.0', 'id': message['id'], 'result': result})
                else:
                    if self.events.full():
                        self.events.get_nowait()
                    self.events.put_nowait(message)
        except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, OSError, ValueError, KeyError) as error:
            if not isinstance(error, asyncio.IncompleteReadError):
                logging.warning('Rust %s protocol ended: %s', 'DAP' if self.dap else 'LSP', str(error)[:300])
            for future in list(self.pending.values()):
                if not future.done():
                    future.set_exception(ConnectionError('Rust protocol disconnected'))
            if not self.events.full():
                self.events.put_nowait({'closed': True})

    async def close(self):
        self.task.cancel()
        self.writer.close()
        await asyncio.gather(self.task, return_exceptions=True)
