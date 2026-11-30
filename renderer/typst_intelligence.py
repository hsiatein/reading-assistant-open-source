"""A fresh offline Tinymist workspace per query; run only as the render job uid."""
import json
import select
from pathlib import Path
import subprocess
import sys


def position(code, line, column):
    lines = code.split('\n')
    row = min(max(line - 1, 0), len(lines) - 1)
    return {'line': row, 'character': len(lines[row][:column].encode('utf-16-le')) // 2}


def source_position(code, pos):
    lines = code.split('\n')
    row = min(max(pos.get('line', 0), 0), len(lines) - 1)
    units = max(0, pos.get('character', 0))
    column = len(lines[row].encode('utf-16-le')[:units*2].decode('utf-16-le', errors='ignore'))
    return {'line': row + 1, 'column': column}


def documentation(value):
    if isinstance(value, list):
        return '\n\n'.join(documentation(v) for v in value)[:10000]
    if isinstance(value, dict):
        value = value.get('value', '')
    return str(value or '')[:10000]


def normalize(kind, data, code, uri):
    if kind == 'complete':
        items = data.get('items', []) if isinstance(data, dict) else data or []
        kinds = {3: 'function', 6: 'variable', 7: 'class', 9: 'module', 14: 'keyword', 15: 'snippet', 21: 'constant'}
        output = []
        for item in items[:200]:
            edit = item.get('textEdit') or {}
            region = edit.get('range') or edit.get('replace')
            # Imports/postfix edits outside the replacement are not applied implicitly.
            if item.get('additionalTextEdits'):
                continue
            row = {'label': item['label'], 'type': kinds.get(item.get('kind'), 'variable'),
                   'detail': str(item.get('detail') or item.get('labelDetails', {}).get('description') or '')[:300],
                   'doc': documentation(item.get('documentation')),
                   'insertText': edit.get('newText', item.get('insertText', item['label'])),
                   'snippet': item.get('insertTextFormat') == 2}
            if region:
                row['range'] = {'from': source_position(code, region['start']), 'to': source_position(code, region['end'])}
            output.append(row)
        return {'items': output}
    if kind == 'hover':
        return {'info': [{'label': 'Typst · Tinymist', 'doc': documentation(data['contents'])}] if data and data.get('contents') else []}
    if kind == 'signature':
        signatures = []
        for item in (data or {}).get('signatures', [])[:4]:
            label = item['label']
            parameters = [p['label'] if isinstance(p['label'], str) else label[p['label'][0]:p['label'][1]] for p in item.get('parameters', [])]
            signatures.append({'label': label, 'parameters': parameters,
                               'active': item.get('activeParameter', data.get('activeParameter')), 'doc': documentation(item.get('documentation'))})
        return {'signatures': signatures}
    if kind == 'definition':
        locations = data if isinstance(data, list) else [data] if data else []
        return {'targets': [{**source_position(code, (v.get('targetSelectionRange') or v.get('range'))['start']), 'name': '本段定义'}
                            for v in locations if (v.get('targetUri') or v.get('uri')) == uri]}
    diagnostics = []
    for item in data or []:
        start = source_position(code, item['range']['start'])
        end = source_position(code, item['range']['end'])
        diagnostics.append({**start, 'end_line': end['line'], 'end_column': end['column'],
                            'message': str(item['message'])[:2000], 'severity': 'error' if item.get('severity', 1) == 1 else 'warning'})
    return {'diagnostics': diagnostics[:100]}


def analyze(folder, body):
    project = folder / 'project'
    project.mkdir(mode=0o700)
    path = project / 'answer.typ'
    code = body['code']
    path.write_text(code, encoding='utf-8')
    # Resolve only images copied into this query's document root.
    from typst_render import write_images
    write_images(project, body.get('images', {}))
    uri = path.as_uri()
    process = subprocess.Popen(['tinymist', 'lsp'], cwd=project, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
    counter = 0
    diagnostics = None
    compiled = False

    def send(message):
        payload = json.dumps({'jsonrpc': '2.0', **message}, ensure_ascii=False).encode()
        process.stdin.write(f'Content-Length: {len(payload)}\r\n\r\n'.encode() + payload)
        process.stdin.flush()

    def receive():
        if not select.select([process.stdout], [], [], 5)[0]:
            raise TimeoutError('Tinymist response timed out.')
        headers = {}
        while True:
            line = process.stdout.readline(4096)
            if not line:
                raise RuntimeError('Tinymist exited without a response.')
            if line in (b'\r\n', b'\n'):
                break
            name, value = line.decode().split(':', 1)
            headers[name.lower()] = value.strip()
        size = int(headers.get('content-length', 0))
        if not 0 < size <= 4*1024*1024:
            raise ValueError('Tinymist response is too large.')
        payload = bytearray()
        while len(payload) < size:
            chunk = process.stdout.read(size-len(payload))
            if not chunk:raise RuntimeError('Incomplete Tinymist response.')
            payload.extend(chunk)
        message = json.loads(payload)
        nonlocal diagnostics, compiled
        if message.get('method') == 'tinymist/compileStatus' and message['params'].get('status') == 'compileSuccess':
            compiled = True
        if message.get('method') == 'textDocument/publishDiagnostics' and message['params'].get('uri') == uri:
            diagnostics = message['params']['diagnostics']
        if 'method' in message and 'id' in message:
            result = [None] * len(message.get('params', {}).get('items', [])) if message['method'] == 'workspace/configuration' else None
            send({'id': message['id'], 'result': result})
        return message

    def call(method, params):
        nonlocal counter
        counter += 1
        key = counter
        send({'id': key, 'method': method, 'params': params})
        while True:
            message = receive()
            if message.get('id') == key and 'method' not in message:
                if 'error' in message:
                    raise RuntimeError('Tinymist could not complete this query.')
                return message.get('result')

    try:
        call('initialize', {'processId': None, 'rootUri': project.as_uri(),
             'capabilities': {'general': {'positionEncodings': ['utf-16']}, 'textDocument': {
                 'publishDiagnostics': {'versionSupport': True},
                 'completion': {'completionItem': {'snippetSupport': True, 'documentationFormat': ['plaintext']}},
                 'hover': {'contentFormat': ['plaintext']}, 'signatureHelp': {'signatureInformation': {'documentationFormat': ['plaintext']}}}},
             'initializationOptions': {'rootPath': str(project), 'typstExtraArgs': ['--root', str(project), str(path)],
                 'exportPdf': 'never', 'compileStatus': 'enable', 'formatterMode': 'disable', 'semanticTokens': 'disable',
                 'completion': {'postfix': False, 'postfixUfcs': False, 'postfixUfcsLeft': False}}})
        send({'method': 'initialized', 'params': {}})
        send({'method': 'textDocument/didOpen', 'params': {'textDocument': {'uri': uri, 'languageId': 'typst', 'version': 1, 'text': code}}})
        kind = body['kind']
        if kind == 'diagnostics':
            call('workspace/executeCommand', {'command': 'tinymist.pinMain', 'arguments': [str(path)]})
            while diagnostics is None and not compiled:
                receive()
            # Empty initial diagnostics may be omitted by Tinymist. Wait for compilation,
            # then drain any following warnings before declaring the document clean.
            while diagnostics is None and select.select([process.stdout], [], [], .1)[0]:
                receive()
            data = diagnostics or []
        else:
            method = {'complete': 'completion', 'hover': 'hover', 'signature': 'signatureHelp', 'definition': 'definition'}[kind]
            data = call('textDocument/' + method, {'textDocument': {'uri': uri}, 'position': position(code, body['line'], body['column'])})
        return {'engine': 'Tinymist 0.15.0', **normalize(kind, data, code, uri)}
    finally:
        process.terminate()
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        process.stdin.close()
        process.stdout.close()


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    try:
        result = analyze(folder, json.loads((folder / 'request.json').read_text(encoding='utf-8')))
    except Exception as error:
        result = {'unavailable': True, 'detail': 'Typst 语言分析暂不可用。', 'error': str(error)[:300]}
    (folder / 'result.json').write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
