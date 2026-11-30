import http.client, socket
class UnixHTTP(http.client.HTTPConnection):
    def connect(self):
        self.sock=socket.socket(socket.AF_UNIX);self.sock.settimeout(3);self.sock.connect('/control/hardware.sock')
c=UnixHTTP('localhost');c.request('GET','/healthz');r=c.getresponse()
assert r.status == 200
