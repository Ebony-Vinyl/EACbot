#!/usr/bin/env python3
import argparse
import json
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request


class NodeAuthorizationError(ValueError):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def server_url(value, allow_loopback=False):
    parsed = urllib.parse.urlsplit(value)
    loopback = parsed.hostname in ('localhost', '127.0.0.1', '::1')
    if parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/'):
        raise ValueError('Server must be an origin without credentials, path or query')
    if not parsed.hostname or (parsed.scheme != 'https' and not (allow_loopback and loopback and parsed.scheme == 'http')):
        raise ValueError('HTTPS is required; HTTP is allowed only for an explicit loopback fixture')
    return value.rstrip('/')


def request(server, path, body, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(server + path, json.dumps(body).encode('utf-8'), headers, method='POST')
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as response:
        data = response.read(16385)
        if len(data) > 16384:
            raise ValueError('Server response is too large')
        return json.loads(data)


def validate_config(config):
    if not isinstance(config, dict) or not re.fullmatch(r'[a-f0-9-]{36}', str(config.get('nodeId', ''))):
        raise ValueError('Invalid node identity')
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', str(config.get('token', ''))):
        raise ValueError('Invalid node credential')
    if not re.fullmatch(r'vps-[a-f0-9]{64}', str(config.get('hostId', ''))):
        raise ValueError('Invalid host identity')
    server_url(config.get('server', ''), config.get('allowLoopback') is True)


def save_config(path, config, replace=False):
    validate_config(config)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    parent = path.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid() or parent.st_mode & 0o077:
        raise ValueError('Node configuration directory must be private to this user')
    if path.is_symlink() or (path.exists() and not replace):
        raise ValueError('Configuration already exists; use --replace to pair again')
    descriptor, temporary = tempfile.mkstemp(prefix='.node-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as stream:
            json.dump(config, stream)
            stream.flush()
            os.fsync(stream.fileno())
        if replace:
            os.replace(temporary, path)
        else:
            os.link(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def load_config(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size > 16384:
            raise ValueError('Node configuration must be a private regular file')
        config = json.load(stream)
    validate_config(config)
    return config


def observation():
    accessible = False
    try:
        result = subprocess.run(['docker', 'info', '--format', '{{.ServerVersion}}'], capture_output=True, timeout=10)
        accessible = result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        pass
    return {'os': platform.system(), 'architecture': platform.machine(), 'dockerAccessible': accessible}


def systemd_word(value):
    value = str(value)
    if any(ord(character) < 32 for character in value):
        raise ValueError('Invalid service argument')
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%').replace('$', '$$') + '"'


def service_unit(program, config, python):
    command = ' '.join(systemd_word(word) for word in (python, program, 'run', '--config', config))
    return '[Unit]\nDescription=EACbot owned host node\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart=' + command + '\nRestart=on-failure\nRestartSec=10\nRestartPreventExitStatus=77 78\nNoNewPrivileges=true\nUMask=0077\n\n[Install]\nWantedBy=default.target\n'


def install_service(config):
    config = config.absolute()
    load_config(config)
    program = config.parent / 'node.py'
    if program == config:
        raise ValueError('Configuration cannot use the node program filename')
    unit_dir = Path.home() / '.config/systemd/user'
    unit_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    unit_path = unit_dir / 'eacbot-node.service'
    if program.is_symlink() or unit_path.is_symlink():
        raise ValueError('Service paths must not be symbolic links')
    if unit_path.exists() and 'Description=EACbot owned host node\n' not in unit_path.read_text():
        raise ValueError('An unrelated service already occupies the node service name')
    contents = Path(__file__).read_bytes()
    descriptor, temporary = tempfile.mkstemp(prefix='.program-', dir=config.parent)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, program)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    unit_path.write_text(service_unit(program, config, sys.executable))
    os.chmod(unit_path, 0o600)
    subprocess.run(['systemctl', '--user', 'daemon-reload'], check=True, capture_output=True, timeout=30)
    subprocess.run(['systemctl', '--user', 'enable', '--now', 'eacbot-node.service'], check=True, capture_output=True, timeout=30)
    subprocess.run(['systemctl', '--user', 'restart', 'eacbot-node.service'], check=True, capture_output=True, timeout=30)
    subprocess.run(['systemctl', '--user', 'is-active', '--quiet', 'eacbot-node.service'], check=True, capture_output=True, timeout=30)
    print('Node user service is active. Confirm its heartbeat in EACbot. Boot without login requires administrator-enabled user lingering.')


def uninstall_service():
    unit = Path.home() / '.config/systemd/user/eacbot-node.service'
    if unit.is_symlink():
        raise ValueError('Service unit must not be a symbolic link')
    if not unit.exists():
        print('Node user service is not installed.')
        return
    subprocess.run(['systemctl', '--user', 'disable', '--now', 'eacbot-node.service'], check=True, capture_output=True, timeout=30)
    unit.unlink()
    subprocess.run(['systemctl', '--user', 'daemon-reload'], check=True, capture_output=True, timeout=30)
    print('Node service removed. Configuration was retained; revoke the node connection in EACbot.')


def main():
    parser = argparse.ArgumentParser(description='EACbot owned host node')
    parser.add_argument('action', choices=('pair', 'run', 'install-service', 'uninstall-service'))
    parser.add_argument('--config', type=Path, default=Path.home() / '.local/share/eacbot-node/config.json')
    parser.add_argument('--server')
    parser.add_argument('--allow-loopback', action='store_true')
    parser.add_argument('--replace', action='store_true')
    args = parser.parse_args()
    if args.action == 'pair':
        server = server_url(args.server or '', args.allow_loopback)
        if args.config.is_symlink() or (args.config.exists() and not args.replace):
            raise ValueError('Configuration already exists; use --replace to pair again')
        if sys.stdin.isatty():
            print('Paste the one-time enrollment code, then press Enter:', file=sys.stderr)
        code = sys.stdin.readline(256).strip()
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', code):
            raise ValueError('Read a valid enrollment code from standard input')
        config = request(server, '/api/owned-nodes/enroll', {'code': code})
        config.update(server=server, allowLoopback=args.allow_loopback)
        save_config(args.config, config, args.replace)
        print('Node paired. Start the node service to report readiness.')
        return
    if platform.system() != 'Linux':
        raise ValueError('The owned host node requires Linux')
    if args.action == 'install-service':
        install_service(args.config)
        return
    if args.action == 'uninstall-service':
        uninstall_service()
        return
    config = load_config(args.config)
    delay = 5
    while True:
        try:
            answer = request(config['server'], '/api/owned-nodes/' + config['nodeId'] + '/heartbeat', observation(), config['token'])
            if answer.get('accepted') is not True:
                raise ValueError('Heartbeat was not acknowledged')
            delay = 5
            time.sleep(30)
        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                raise NodeAuthorizationError('Node authorization was revoked or changed; pair again') from None
            print('Heartbeat HTTP failure: ' + str(error.code), file=sys.stderr)
            time.sleep(delay)
            delay = min(60, delay * 2)
        except (OSError, ValueError):
            print('Heartbeat unavailable; retrying.', file=sys.stderr)
            time.sleep(delay)
            delay = min(60, delay * 2)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
    except NodeAuthorizationError:
        print('Node authorization was revoked or changed. Pair again before restarting.', file=sys.stderr)
        sys.exit(77)
    except (OSError, ValueError, urllib.error.HTTPError, subprocess.SubprocessError):
        print('Node operation failed. Check server access and local configuration; no credentials were logged.', file=sys.stderr)
        sys.exit(78)
