/** Python 3 POSIX PTY bridge: Docker's non-TTY stdin carries newline-delimited JSON, not terminal bytes. */
export const WORKSPACE_PTY_PROGRAM = String.raw`
import os, pty, signal, select, sys, json, base64, fcntl, termios, struct
pid, master = pty.fork()
if pid == 0:
    os.environ['TERM'] = 'xterm-256color'
    os.execvp('/bin/bash', ['bash', '--noprofile', '--norc', '-i'])
def emit(value):
    sys.stdout.write(json.dumps(value) + '\n')
    sys.stdout.flush()
buffer = b''
try:
    while True:
        ready, _, _ = select.select([master, sys.stdin.buffer], [], [], 1)
        if master in ready:
            try:
                output = os.read(master, 16384)
            except OSError:
                break
            if not output:
                break
            emit(dict(type='output', data=base64.b64encode(output).decode('ascii')))
        if sys.stdin.buffer in ready:
            incoming = os.read(sys.stdin.fileno(), 16384)
            if not incoming:
                break
            buffer += incoming
            if len(buffer) > 65536:
                raise ValueError('terminal frame too large')
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                frame = json.loads(line)
                if frame.get('type') == 'input':
                    data = base64.b64decode(frame['data'], validate=True)
                    if len(data) > 16384:
                        raise ValueError('terminal input too large')
                    while data:
                        count = os.write(master, data)
                        data = data[count:]
                elif frame.get('type') == 'resize':
                    rows, cols = frame['rows'], frame['cols']
                    if type(rows) is not int or type(cols) is not int or not 1 <= rows <= 500 or not 1 <= cols <= 500:
                        raise ValueError('invalid terminal dimensions')
                    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
                elif frame.get('type') == 'close':
                    raise EOFError()
                else:
                    raise ValueError('unknown terminal frame')
except EOFError:
    pass
finally:
    try:
        foreground = os.tcgetpgrp(master)
        if foreground != os.getpgrp():
            os.killpg(foreground, signal.SIGHUP)
    except (OSError, ProcessLookupError):
        pass
    os.close(master)
    try:
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    _, status = os.waitpid(pid, 0)
    emit(dict(type='exit', code=os.waitstatus_to_exitcode(status)))
`;
