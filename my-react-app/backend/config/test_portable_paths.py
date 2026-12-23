"""可攜性：.env 的相對路徑以專案根目錄為基準，不依賴啟動時所在的目錄，也不綁死任何電腦的絕對路徑。"""
import os
import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase

from config import firebase_init, logging as app_logging


class ResolveServiceAccountPathTests(SimpleTestCase):
    def test_absolute_path_is_kept_as_is(self):
        absolute = os.path.abspath(os.path.join(os.sep, "somewhere", "key.json"))
        self.assertEqual(firebase_init.resolve_service_account_path(absolute), absolute)

    def test_relative_path_is_anchored_at_project_root(self):
        result = firebase_init.resolve_service_account_path("serviceAccountKey.json")
        self.assertEqual(result, os.path.join(firebase_init.PROJECT_ROOT, "serviceAccountKey.json"))

    def test_relative_path_ignores_current_directory(self):
        before = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                result = firebase_init.resolve_service_account_path("keys/sa.json")
            finally:
                os.chdir(before)
        self.assertEqual(result, os.path.join(firebase_init.PROJECT_ROOT, "keys", "sa.json"))

    def test_unset_means_no_firebase_even_if_root_key_exists(self):
        # 沒設定就是沒設定：不能因為根目錄剛好有金鑰檔就偷偷啟用 Firebase（本機行為不變）
        with mock.patch("os.path.isfile", return_value=True):
            for raw in (None, "", "   "):
                self.assertIsNone(firebase_init.resolve_service_account_path(raw))


class LogDirTests(SimpleTestCase):
    def _log_file(self, **env):
        with mock.patch.dict(os.environ, env, clear=False), mock.patch("os.makedirs"):
            os.environ.pop("LOG_DIR", None) if "LOG_DIR" not in env else None
            cfg = app_logging.get_logging_config("x.log")
        return cfg["handlers"]["file"]["filename"]

    def test_default_is_under_project_root(self):
        self.assertEqual(self._log_file(), os.path.join(app_logging.BASE_DIR, "logs", "x.log"))

    def test_relative_log_dir_is_anchored_at_project_root(self):
        self.assertEqual(self._log_file(LOG_DIR="my-logs"), os.path.join(app_logging.BASE_DIR, "my-logs", "x.log"))

    def test_absolute_log_dir_is_kept(self):
        absolute = os.path.abspath(os.path.join(os.sep, "var", "logs"))
        self.assertEqual(self._log_file(LOG_DIR=absolute), os.path.join(absolute, "x.log"))

    def test_blank_log_dir_uses_default(self):
        self.assertEqual(self._log_file(LOG_DIR=""), os.path.join(app_logging.BASE_DIR, "logs", "x.log"))


class DefaultBackupDirTests(SimpleTestCase):
    def test_default_backup_dir_is_inside_project(self):
        from adminapi.management.commands import export_dictionary_sqlite as cmd
        root = Path(firebase_init.PROJECT_ROOT)
        if "PG_BACKUP_DIR" not in os.environ:
            self.assertEqual(cmd.DEFAULT_BACKUP_DIR, root / "backups")
