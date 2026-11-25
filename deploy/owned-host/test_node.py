import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
import urllib.request
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('owned_node', Path(__file__).with_name('node.py'))
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)


class NodeTests(unittest.TestCase):
    def test_server_validation(self):
        self.assertEqual(node.server_url('https://example.test/'), 'https://example.test')
        self.assertEqual(node.server_url('http://127.0.0.1:1234', True), 'http://127.0.0.1:1234')
        for url in ('http://example.test', 'https://user:secret@example.test', 'https://example.test/path', 'https://example.test?token=x'):
            with self.assertRaises(ValueError):
                node.server_url(url, True)

    def test_config_is_private_and_never_silently_replaced(self):
        with tempfile.TemporaryDirectory(prefix='eac-node-test-') as directory:
            path = Path(directory) / 'private' / 'config.json'
            config = dict(nodeId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', hostId='vps-' + 'b' * 64, token='c' * 43, server='https://example.test', allowLoopback=False)
            node.save_config(path, config)
            self.assertEqual(node.load_config(path), config)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(ValueError):
                node.save_config(path, config)
            os.chmod(path, 0o644)
            with self.assertRaises(ValueError):
                node.load_config(path)

    def test_authenticated_redirect_is_not_followed(self):
        request = urllib.request.Request('https://example.test', headers={'Authorization': 'Bearer secret'})
        self.assertIsNone(node.NoRedirect().redirect_request(request, None, 302, '', {}, 'https://other.test'))

    def test_service_unit_quotes_paths_and_prevents_revocation_restart(self):
        text = node.service_unit('/home/user space/100%/$node.py', '/home/user space/config.json', '/usr/bin/python3')
        self.assertIn('"/home/user space/100%%/$$node.py"', text)
        self.assertIn('RestartPreventExitStatus=77 78', text)
        with self.assertRaises(ValueError):
            node.systemd_word('/tmp/file\nExecStart=bad')

    def test_service_install_reads_back_active_status_and_uninstall_keeps_credentials(self):
        with tempfile.TemporaryDirectory(prefix='eac-node-service-') as directory:
            home = Path(directory)
            config_path = home / 'private/config.json'
            config = dict(nodeId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', hostId='vps-' + 'b' * 64, token='c' * 43, server='https://example.test', allowLoopback=False)
            node.save_config(config_path, config)
            with patch.object(node.Path, 'home', return_value=home), patch.object(node.subprocess, 'run') as run:
                node.install_service(config_path)
                self.assertEqual(run.call_args.args[0], ['systemctl', '--user', 'is-active', '--quiet', 'eacbot-node.service'])
                self.assertTrue((home / '.config/systemd/user/eacbot-node.service').exists())
                node.uninstall_service()
                self.assertFalse((home / '.config/systemd/user/eacbot-node.service').exists())
            self.assertEqual(node.load_config(config_path), config)


if __name__ == '__main__':
    unittest.main()
