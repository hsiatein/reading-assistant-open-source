import socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(3)
    s.connect('/control/julia.sock')
    s.sendall(b'GET /healthz HTTP/1.0\r\nHost: runner\r\n\r\n')
    assert b'200 OK' in s.recv(1024)
