"""Offline checks using a temporary Git checkout, with no downloads."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import prepare


class InstallTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.work = self.root / 'checkout'
        self.state = self.work / '.git/munew.json'
        self.work.mkdir()
        swap = patch.multiple(prepare, WORK=self.work, STATE=self.state)
        swap.start()
        self.addCleanup(swap.stop)
        prepare.git('init', '--quiet')
        self.target = self.work / 'main.ts'
        self.target.write_text('original')
        prepare.git('add', 'main.ts')
        prepare.git('-c', 'user.name=test', '-c', 'user.email=test@example.org',
                    'commit', '-qm', 'initial')
        self.source = self.root / 'update.ts'
        self.source.write_text('updated')
        self.files = {'main.ts': self.source}
        self.old = {'files': {'main.ts': prepare.digest(self.target)}}

    def test_idempotent(self):
        prepare.install(self.files, self.old, False)
        saved = self.target.stat().st_mtime_ns
        prepare.install(self.files, self.old, False)
        self.assertEqual(self.target.read_text(), 'updated')
        self.assertEqual(self.target.stat().st_mtime_ns, saved)

    def test_staged_content_with_restored_worktree(self):
        self.target.write_text('local')
        prepare.git('add', 'main.ts')
        self.target.write_text('original')
        with self.assertRaises(SystemExit):
            prepare.install(self.files, self.old, False)
        self.assertEqual(prepare.git('show', ':main.ts'), 'local')
        self.assertEqual(self.target.read_text(), 'original')

    def test_preflight_before_writes(self):
        self.files['other.ts'] = self.source
        (self.work / 'other.ts').write_text('local')
        with self.assertRaises(SystemExit):
            prepare.install(self.files, self.old, False)
        self.assertEqual(self.target.read_text(), 'original')
        self.assertFalse(self.state.exists())

    def test_redirected_parent(self):
        (self.work / 'src').symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(SystemExit):
            prepare.install({'src/out.ts': self.source}, self.old, False)
        self.assertFalse((self.root / 'out.ts').exists())
