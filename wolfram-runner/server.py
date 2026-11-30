"""Single-user LAN bridge; only the configured assistant address may connect."""
import argparse
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
import re
import threading
from urllib.parse import urlsplit
from runtime import Runtime
from symbols import analysis


def serve(runtime, bind, port, peers, parent_pid=0):
    from notebooks import Notebooks
    notebooks = Notebooks(runtime)
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass

        def send_data(self, status, data, mime='application/json'):
            payload = json.dumps(data, ensure_ascii=False).encode() if mime == 'application/json' else data
            self.send_response(status); self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(payload))); self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff'); self.end_headers()
            try: self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError): pass

        def handle_request(self, mutation=False):
            self.connection.settimeout(10)
            if self.client_address[0] not in peers: return self.send_data(403, {'detail': '来源地址未开放。'})
            origin = self.headers.get('Origin')
            if origin or self.headers.get('Sec-Fetch-Site') == 'cross-site': return self.send_data(403, {'detail': '请通过阅读助手使用此服务。'})
            body = {}
            try:
                if mutation:
                    if self.headers.get('X-Book-Assistant') != '1': return self.send_data(403, {'detail': '请求来源无效。'})
                    length = int(self.headers.get('Content-Length', '0'))
                    maximum = 2*1024*1024 if urlsplit(self.path).path.startswith('/notebooks/') else 512000
                    if not 1 <= length <= maximum or self.headers.get('Transfer-Encoding'): raise ValueError('请求大小无效。')
                    body = json.loads(self.rfile.read(length))
                    if not isinstance(body, dict): raise ValueError('请提交 JSON 对象。')
                path = urlsplit(self.path).path
                if path.startswith('/notebooks/'):
                    return self.send_data(200, notebooks.request(path, body, mutation))
                if not mutation and path == '/healthz': return self.send_data(200, runtime.health())
                if mutation and path == '/analysis':
                    if not isinstance(body.get('code', ''), str) or len(body.get('code', '')) > 60000: raise ValueError('代码过长。')
                    return self.send_data(200, analysis(body))
                if mutation and path == '/sessions':
                    if set(body) - {'code', 'stdin', 'mode', 'breakpoints', 'timeout_seconds'}: raise ValueError('未知计算参数。')
                    return self.send_data(200, runtime.start(body))
                match = re.fullmatch(r'/sessions/([a-f0-9]{32})(?:/(command|figures/[1-4]))?', path)
                if match:
                    key, action = match.groups()
                    if not mutation and not action: return self.send_data(200, runtime.state(key))
                    if mutation and action == 'command':
                        if body.get('action') != 'stop': raise ValueError('当前仅支持停止计算。')
                        return self.send_data(200, runtime.stop(key))
                    if not mutation and action and action.startswith('figures/'):
                        return self.send_data(200, runtime.image(key, int(action[-1])), 'image/png')
                return self.send_data(404, {'detail': '接口不存在。'})
            except BlockingIOError as e: return self.send_data(429, {'detail': str(e)})
            except KeyError: return self.send_data(404, {'detail': '会话已过期，请重新运行。'})
            except (ValueError, TypeError, OverflowError) as e: return self.send_data(422, {'detail': str(e)[:400]})
            except Exception: return self.send_data(500, {'detail': '计算服务暂时不可用。'})

        def do_GET(self): self.handle_request()
        def do_POST(self): self.handle_request(True)

    server = ThreadingHTTPServer((bind, port), Handler); server.daemon_threads = True
    if parent_pid and os.name == 'nt':
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        parent = kernel.OpenProcess(0x100000, False, parent_pid)
        if not parent:
            server.server_close(); raise RuntimeError('Startup parent process is no longer available.')
        def parent_exit():
            try:
                kernel.WaitForSingleObject(parent, 0xffffffff)
                notebooks.close(); runtime.close(); server.shutdown()
            finally: kernel.CloseHandle(parent)
        threading.Thread(target=parent_exit, daemon=True).start()
    try: server.serve_forever()
    finally: notebooks.close(); runtime.close(); server.server_close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--kernel', required=True); parser.add_argument('--data', required=True)
    parser.add_argument('--bind', default='127.0.0.1'); parser.add_argument('--port', type=int, default=19889)
    parser.add_argument('--allow-peer', action='append', default=[])
    parser.add_argument('--parent-pid', type=int, default=0)
    args = parser.parse_args()
    bind = ipaddress.ip_address(args.bind)
    if bind.is_unspecified or not (bind.is_private or bind.is_loopback): parser.error('Bind to a specific private or loopback IP.')
    peers = {'127.0.0.1', str(bind)} | {str(ipaddress.ip_address(p)) for p in args.allow_peer}
    serve(Runtime(args.kernel, args.data), str(bind), args.port, peers, args.parent_pid)
