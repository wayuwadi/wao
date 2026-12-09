import hashlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'deploy/actions'))
import receive
import sign_desktop as signer


class PrivateSignerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.queue = self.root / 'queue'
        self.work = self.root / 'work'
        self.raw = self.work / 'raw'
        self.raw.mkdir(parents=True)
        self.sha = 'a' * 40
        self.run = '23'
        self.expected = {}
        for platform, name in [('mac', 'WAO.app.tar.gz'), ('windows', 'WAO Desktop_2.0.0-alpha.1528_x64-setup.exe')]:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w') as zipout:
                zipout.writestr(name, platform.encode())
            size = buf.tell()
            digest = hashlib.sha256(buf.getvalue()).hexdigest()
            buf.seek(0)
            receive.desktop_bundle({'desktopQueue': self.queue}, self.sha, self.run, platform, buf)
            self.expected[platform] = {'digest': 'sha256:' + digest, 'size_in_bytes': size}

    def extract(self):
        return signer.extract_pair(self.queue / self.sha / self.run, self.work, self.raw,
                                   self.expected, '2.0.0')

    def test_verified_pair_for_same_build(self):
        self.assertEqual(self.extract(), '2.0.0-alpha.1528')
        self.assertEqual(sorted(p.read_bytes() for p in self.raw.iterdir()), [b'mac', b'windows'])

    def test_modified_artifact_refused_before_signing(self):
        self.expected['windows']['digest'] = 'sha256:' + 'b' * 64
        with self.assertRaisesRegex(ValueError, 'digest mismatch'):
            self.extract()
        self.assertEqual(list(self.raw.iterdir()), [])

    def test_receiver_rejects_other_download_origins(self):
        for url in ['http://127.0.0.1/file?sig=x', 'https://other.blob.core.windows.net/file?sig=x',
                    'https://productionresultssa1.blob.core.windows.net@localhost/file?sig=x']:
            with self.assertRaisesRegex(ValueError, 'Invalid GitHub'):
                receive.fetch_desktop({}, self.sha, self.run, 'mac', url)

    def test_green_pr_or_different_commit_cannot_be_signed(self):
        info = dict(id=23, head_sha=self.sha, head_branch='main', head_repository={'full_name': signer.REPO},
                    event='push', path='.github/workflows/desktop-windows.yml', conclusion='success')
        for changed in [{'event': 'pull_request'}, {'head_sha': 'b' * 40}, {'conclusion': 'failure'}]:
            with patch.object(signer, 'github', return_value={**info, **changed}), self.assertRaises(ValueError):
                signer.trusted_run(self.sha, '23')
