"""可攜性守門：已追蹤的程式與設定檔不得寫死「這台電腦」的絕對路徑。

專案要能在不同電腦（本機開發機、學校的 Windows 主機）執行，所以程式裡不能出現
磁碟代號路徑（C:\\Users\\...、Z:/Desktop/...）、\\\\Mac\\ 這類網路路徑或 /Users/、/home/<人>/ 。
路徑一律用環境變數、或相對於 __file__／專案根目錄計算（見 backend/config/firebase_init.py）。

用法：python scripts/check_no_local_paths.py   （發現問題時結束碼 1）
說明文字裡的範例請改成通用寫法（例如 C:\\path\\to\\...）；真的需要例外時，在該行加上 `# local-path-ok`。
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCAN_SUFFIXES = {".py", ".js", ".jsx", ".mjs", ".cjs", ".json", ".yml", ".yaml", ".ps1", ".sh", ".conf", ".toml", ".cfg", ".md"}
SKIP_PARTS = {"node_modules", "dist", "__pycache__", "migrations", ".github"}
SKIP_FILES = {"package-lock.json", "requirements.lock", "requirements-dev.lock", "check_no_local_paths.py"}
# 磁碟代號路徑（C:\ 、Z:/ ，前面不能是英數，排除 http: 之類）、Mac 網路磁碟、使用者家目錄
PATTERN = re.compile(r"(?<![A-Za-z0-9_-])[A-Z]:[\\/]{1,2}(?=[A-Za-z0-9_$%.])|\\\\Mac\\|/Users/[A-Za-z]|/home/[a-z][a-z0-9_-]+/")
# 這些是「示範或測試用的假路徑」，不是本機路徑
ALLOWED_SNIPPETS = ("C:\\path\\to", "C:/path/to", "C:\\secret\\path", "C:\\\\secret", "C:/secret/path", "C:\\Program Files\\", "/home/app/", "/home/runner/", "/home/user/")


def tracked_files() -> list[Path]:
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    paths = [ROOT / p for p in out.decode("utf-8", "replace").split("\0") if p]
    return [p for p in paths if p.suffix in SCAN_SUFFIXES and p.name not in SKIP_FILES and not (SKIP_PARTS & set(p.parts))]


def find_problems() -> list[str]:
    problems = []
    for path in tracked_files():
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for number, line in enumerate(lines, 1):
            if "local-path-ok" in line:
                continue
            # 先把允許的示範路徑拿掉再檢查：同一行還有別的本機路徑時照樣會被抓到
            stripped = line
            for snippet in ALLOWED_SNIPPETS:
                stripped = stripped.replace(snippet, "")
            if not PATTERN.search(stripped):
                continue
            problems.append(f"{path.relative_to(ROOT).as_posix()}:{number}: {line.strip()[:140]}")
    return problems


def main() -> int:
    # Windows 主控台預設編碼印不出中文，統一用 UTF-8
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    problems = find_problems()
    if problems:
        print("發現寫死的本機路徑（請改用環境變數或相對於專案根目錄的路徑）：")
        print("\n".join(problems))
        return 1
    print("沒有發現寫死的本機路徑。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
