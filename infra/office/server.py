"""One document at a time. No network, persistent storage, credentials or user filenames."""
import contextlib
import os
from pathlib import Path
import secrets
import signal
import socketserver
import subprocess
import sys
import tempfile
import time
import zipfile

SOCKET = Path('/run/office/convert.sock')
LIMIT = 25 * 1024 * 1024
FORMATS = {'doc': 'writer', 'docx': 'writer', 'xls': 'calc', 'xlsx': 'calc'}


def validate(path, ext):
    with path.open('rb') as file:
        magic = file.read(8)
    if ext in ('doc', 'xls'):
        if magic != bytes.fromhex('d0cf11e0a1b11ae1'):
            raise ValueError()
        return
    if not magic.startswith(b'PK\x03\x04'):
        raise ValueError()
    with zipfile.ZipFile(path) as z:
        entries = z.infolist()
        if len(entries) > 6000 or sum(e.file_size for e in entries) > 128 * 1024 * 1024:
            raise ValueError()
        if any(e.flag_bits & 1 or e.filename.lower().endswith('vbaproject.bin') for e in entries):
            raise ValueError()
        z.getinfo('word/document.xml' if ext == 'docx' else 'xl/workbook.xml')


def export(path, ext):
    import uno
    from com.sun.star.beans import PropertyValue
    from com.sun.star.document.MacroExecMode import NEVER_EXECUTE
    from com.sun.star.document.UpdateDocMode import NO_UPDATE
    from com.sun.star.connection import NoConnectException

    def props(**values):
        return tuple(PropertyValue(Name=k, Value=v) for k, v in values.items())

    validate(path, ext)
    pipe = 'pipe,name=chaggu' + secrets.token_hex(16) + ';urp;'
    lo = subprocess.Popen(['soffice', '--headless', '--norestore', '--nologo',
                           '-env:UserInstallation=' + (path.parent / 'profile').as_uri(),
                           '--accept=' + pipe + 'StarOffice.ComponentContext'])
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
    while lo.poll() is None:
        try:
            ctx = resolver.resolve('uno:' + pipe + 'StarOffice.ComponentContext')
            break
        except NoConnectException:
            time.sleep(0.05)
    else:
        raise RuntimeError()
    desktop = ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', ctx)
    doc = desktop.loadComponentFromURL(path.as_uri(), '_blank', 0, props(
        Hidden=True, ReadOnly=True, Silent=True, MacroExecutionMode=NEVER_EXECUTE, UpdateDocMode=NO_UPDATE))
    expected = 'text.TextDocument' if FORMATS[ext] == 'writer' else 'sheet.SpreadsheetDocument'
    if not doc or not doc.supportsService('com.sun.star.' + expected):
        raise ValueError()
    doc.storeToURL(path.with_suffix('.pdf').as_uri(), props(FilterName=FORMATS[ext] + '_pdf_Export'))
    doc.close(True)
    desktop.terminate()


class Convert(socketserver.StreamRequestHandler):
    timeout = 8

    def handle(self):
        try:
            # Protocol over a private Unix socket: "ext size\n", then exactly size bytes.
            ext, length = self.rfile.readline(32).decode('ascii').split()
            if ext not in FORMATS or not 0 < int(length) <= LIMIT:
                raise ValueError()
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / ('input.' + ext)
                data = self.rfile.read(int(length))
                if len(data) != int(length):
                    raise ValueError()
                path.write_bytes(data)
                proc = subprocess.Popen([sys.executable, '-B', __file__, ext], start_new_session=True,
                                        cwd=folder, env=dict(PATH='/usr/bin:/bin', HOME=folder,
                                                            TMPDIR=folder, LANG='C.UTF-8'),
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                try:
                    if proc.wait(35) != 0:
                        raise ValueError()
                finally:
                    with contextlib.suppress(ProcessLookupError):
                        os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                pdf = path.with_suffix('.pdf')
                if pdf.is_symlink() or not pdf.is_file() or pdf.stat().st_size > LIMIT:
                    raise ValueError()
                result = pdf.read_bytes()
        except Exception:
            return  # Empty response. Never log the contents of client files.
        self.wfile.write(result)


if __name__ == '__main__':
    if len(sys.argv) == 2:
        export(Path.cwd() / ('input.' + sys.argv[1]), sys.argv[1])
    else:
        os.umask(0o077)
        SOCKET.unlink(missing_ok=True)
        with socketserver.UnixStreamServer(str(SOCKET), Convert) as server:
            SOCKET.chmod(0o660)
            server.serve_forever()
