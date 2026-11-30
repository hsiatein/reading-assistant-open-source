"""Daily, verified data snapshots. No model inference or external scheduler needed."""
import asyncio
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import io
import json
import logging
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import tarfile
import tempfile
import time
import uuid

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

DAY = 86400
RETRY = 3600
NAME = re.compile(r'^reader-\d{8}T\d{12}Z-[a-f0-9]{8}\.tar\.gz$')
EXCLUDED = ['books and model files', 'speech, OCR and chapter caches',
            'deployment backups, build archives and logs', 'browser-only preferences']


class BackupSettings(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    enabled: bool = True
    retain: int = Field(default=100, ge=1, le=1000)


def private_json(path, data):
    temporary = path.with_name('.' + path.name + '-' + uuid.uuid4().hex + '.tmp')
    try:
        with temporary.open('x', encoding='utf-8') as stream:
            temporary.chmod(0o600)
            json.dump(data, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def verify_archive(path):
    """Read every archived byte and compare its size/hash without extracting it."""
    actual = {}
    manifest = None
    with tarfile.open(path, 'r:gz') as archive:
        for member in archive:
            name = PurePosixPath(member.name)
            if (not member.isfile() or name.is_absolute() or '..' in name.parts
                    or '\\' in member.name or member.name in actual):
                raise ValueError('Invalid backup member')
            if member.name == 'manifest.json':
                if manifest is not None or member.size > 16 * 1024 * 1024:
                    raise ValueError('Invalid backup manifest')
                manifest = json.load(archive.extractfile(member))
                continue
            if name.parts[0] not in ('data', 'config'):
                raise ValueError('Invalid backup path')
            digest = hashlib.sha256()
            size = 0
            with archive.extractfile(member) as source:
                while chunk := source.read(1024 * 1024):
                    digest.update(chunk)
                    size += len(chunk)
            actual[member.name] = {'size': size, 'sha256': digest.hexdigest()}
    if (not manifest or manifest.get('version') != 1 or manifest.get('files') != actual
            or 'data/reader.sqlite3' not in actual):
        raise ValueError('Backup integrity check failed')
    return manifest


class Backups:
    def __init__(self, data, registry):
        self.data = Path(data).resolve()
        self.registry = Path(registry)
        self.root = self.data / 'automatic-backups'
        if self.root.is_symlink():
            raise ValueError('Backup directory must not be a symlink')
        self.root.mkdir(mode=0o700, exist_ok=True)
        self.config_path = self.data / 'backup-settings.json'
        self.state_path = self.root / 'status.json'
        self.settings = BackupSettings()
        self.state = {}
        self.load_error = ''
        try:
            if self.config_path.exists():
                self.settings = BackupSettings.model_validate_json(self.config_path.read_text(encoding='utf-8'))
            if self.state_path.exists():
                self.state = json.loads(self.state_path.read_text(encoding='utf-8'))
                if not isinstance(self.state, dict):
                    raise ValueError('Invalid status')
        except (OSError, ValueError):
            self.settings = BackupSettings(enabled=False)
            self.state = {}
            self.load_error = '备份设置或状态无法读取，请重新保存备份设置。'
        self.job = None
        self.scheduler = None
        self.stopping = asyncio.Event()

    def archives(self):
        rows = []
        for path in self.root.iterdir():
            if NAME.fullmatch(path.name) and not path.is_symlink() and path.is_file():
                try:
                    stamp = datetime.strptime(path.name[7:29], '%Y%m%dT%H%M%S%fZ').replace(tzinfo=timezone.utc)
                    rows.append({'name': path.name, 'created': stamp.timestamp(), 'bytes': path.stat().st_size})
                except (ValueError, FileNotFoundError):
                    continue
        return sorted(rows, key=lambda row: row['name'])

    @property
    def running(self):
        return self.job is not None and not self.job.done()

    def next_due(self, rows):
        if not self.settings.enabled:
            return None
        latest = rows[-1]['created'] if rows else 0
        last = max(latest, float(self.state.get('last_success') or 0))
        retry = float(self.state.get('last_attempt') or 0) + RETRY if self.state.get('error') else 0
        return max(last + DAY if last else 0, retry)

    def status(self):
        rows = self.archives()
        return {**self.settings.model_dump(), 'interval_hours': 24, 'running': self.running,
                'count': len(rows), 'total_bytes': sum(row['bytes'] for row in rows),
                'latest': rows[-1] if rows else None,
                'last_attempt': self.state.get('last_attempt'),
                'last_success': self.state.get('last_success'),
                'next_backup': self.next_due(rows),
                'error': self.load_error or self.state.get('error', ''),
                'directory': str(self.root), 'recent': list(reversed(rows[-5:]))}

    def save_settings(self, body):
        private_json(self.config_path, body.model_dump())
        self.settings = body
        self.load_error = ''

    def copy_snapshot(self, source, target):
        # Uploads/artifacts are immutable once referenced by the database. Capture
        # the database first, then their files, to include every referenced asset.
        if source.is_symlink() or not source.is_file():
            raise ValueError('Expected a regular data file')
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.suffix in ('.sqlite', '.sqlite3', '.db'):
            deadline = time.monotonic() + 180
            def progress(*_):
                if time.monotonic() > deadline:
                    raise TimeoutError('Database snapshot timed out')
            with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=5)) as src:
                with closing(sqlite3.connect(target)) as dst:
                    src.backup(dst, pages=256, progress=progress, sleep=.05)
                    if dst.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                        raise ValueError('Database integrity check failed')
        else:
            # Fix the byte limit when opening append-only Codex session logs.
            with source.open('rb') as src, target.open('xb') as dst:
                remaining = os.fstat(src.fileno()).st_size
                while remaining:
                    chunk = src.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError('Data changed while copying')
                    dst.write(chunk)
                    remaining -= len(chunk)
        target.chmod(0o600)

    def copy_tree(self, source, target):
        if source.is_symlink():
            raise ValueError('Linked data directory is not supported')
        if not source.exists():
            return
        for folder, dirs, files in os.walk(source, followlinks=False):
            for name in dirs:
                if (Path(folder) / name).is_symlink():
                    raise ValueError('Linked data directory is not supported')
            for name in sorted(files):
                path = Path(folder) / name
                self.copy_snapshot(path, target / path.relative_to(source))

    def create_archive(self):
        created = round(time.time(), 6)
        stamp = datetime.fromtimestamp(created, timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        name = f'reader-{stamp}-{uuid.uuid4().hex[:8]}.tar.gz'
        final = self.root / name
        partial = self.root / ('.' + name + '.partial')
        try:
            with tempfile.TemporaryDirectory(prefix='.work-', dir=self.root) as work:
                stage = Path(work)
                self.copy_snapshot(self.data / 'reader.sqlite3', stage / 'data/reader.sqlite3')
                for name in ('ai-providers.json', 'ai-providers-draft.json', 'backup-settings.json'):
                    source = self.data / name
                    if source.exists():
                        self.copy_snapshot(source, stage / 'data' / name)
                    elif name == 'backup-settings.json':
                        private_json(stage / 'data' / name, self.settings.model_dump())
                for name in ('uploads', 'artifacts', 'ui-fonts'):
                    self.copy_tree(self.data / name, stage / 'data' / name)
                codex = self.data / 'codex'
                if codex.is_symlink():
                    raise ValueError('Linked Codex directory is not supported')
                if codex.exists():
                    for source in sorted(codex.iterdir()):
                        if (source.name in ('auth.json', 'config.toml', 'installation_id')
                                or (source.suffix in ('.sqlite', '.sqlite3', '.db')
                                    and not source.name.startswith('logs_'))):
                            self.copy_snapshot(source, stage / 'data/codex' / source.name)
                    for name in ('sessions', 'archived_sessions', 'memories'):
                        self.copy_tree(codex / name, stage / 'data/codex' / name)
                if self.registry.exists():
                    self.copy_snapshot(self.registry, stage / 'config/books.json')
                manifest = {'version': 1, 'created': created, 'files': {}, 'excluded': EXCLUDED}
                with partial.open('xb') as raw:
                    partial.chmod(0o600)
                    with tarfile.open(fileobj=raw, mode='w:gz', compresslevel=3) as archive:
                        for path in sorted(stage.rglob('*')):
                            if not path.is_file():
                                continue
                            relative = path.relative_to(stage).as_posix()
                            with path.open('rb') as stream:
                                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
                            manifest['files'][relative] = {'size': path.stat().st_size, 'sha256': digest}
                            archive.add(path, arcname=relative, recursive=False)
                        data = json.dumps(manifest, ensure_ascii=False, indent=2).encode()
                        info = tarfile.TarInfo('manifest.json')
                        info.size = len(data)
                        info.mode = 0o600
                        archive.addfile(info, io.BytesIO(data))
                    raw.flush()
                    os.fsync(raw.fileno())
                verify_archive(partial)
                os.replace(partial, final)
            # Only our finalized archives are eligible, never deployment backups,
            # partial files, symlinks or files from any other directory.
            self.prune()
            return {'name': final.name, 'created': created, 'bytes': final.stat().st_size}
        finally:
            partial.unlink(missing_ok=True)

    def prune(self):
        for row in self.archives()[:-self.settings.retain]:
            path = self.root / row['name']
            if path.parent.resolve() != self.root.resolve() or path.is_symlink():
                raise ValueError('Unsafe retention target')
            path.unlink()

    async def run(self):
        self.state['last_attempt'] = time.time()
        try:
            result = await asyncio.to_thread(self.create_archive)
            self.state.update(last_success=result['created'], error='')
        except Exception:
            # Diagnostics never include configuration contents or credentials.
            logging.getLogger(__name__).exception('Automatic data backup failed')
            self.state['error'] = '备份或旧备份清理失败，请检查剩余空间、目录权限和服务日志；现有有效备份仍保留。'
        try:
            await asyncio.to_thread(private_json, self.state_path, self.state)
        except OSError:
            self.state['error'] = '备份状态写入失败，请检查剩余空间和目录权限。'

    def trigger(self):
        if self.running:
            raise HTTPException(409, '正在备份，请等待当前备份完成。')
        if self.stopping.is_set():
            raise HTTPException(503, '服务正在停止。')
        self.job = asyncio.create_task(self.run())

    async def loop(self):
        while not self.stopping.is_set():
            try:
                due = self.next_due(await asyncio.to_thread(self.archives))
                if due is not None and time.time() >= due and not self.running and not self.stopping.is_set():
                    self.trigger()
            except Exception:
                logging.getLogger(__name__).exception('Backup schedule check failed')
                self.state['error'] = '无法读取备份目录，请检查空间和权限。'
                self.state['last_attempt'] = time.time()
            try:
                await asyncio.wait_for(self.stopping.wait(), timeout=60)
            except asyncio.TimeoutError:
                pass

    async def start(self):
        self.scheduler = asyncio.create_task(self.loop())

    async def close(self):
        self.stopping.set()
        if self.scheduler:
            await self.scheduler
        if self.job:
            await self.job


def install_backups(app, service, protect):
    @app.get('/_assist/backups')
    async def status():
        return JSONResponse(await asyncio.to_thread(service.status), headers={'Cache-Control': 'no-store'})

    @app.post('/_assist/backups/settings')
    async def settings(body: BackupSettings, request: Request):
        protect(request)
        if service.running:
            raise HTTPException(409, '正在备份，请完成后再修改设置。')
        service.save_settings(body)
        return await asyncio.to_thread(service.status)

    @app.post('/_assist/backups/run', status_code=202)
    async def run(request: Request):
        protect(request)
        service.trigger()
        return {'accepted': True}


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Verify a reading assistant backup without extracting secrets.')
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    manifest = verify_archive(args.archive)
    print(json.dumps({'verified': True, 'files': len(manifest['files']), 'created': manifest['created']}))
