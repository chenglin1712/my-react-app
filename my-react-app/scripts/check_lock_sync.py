"""檢查 requirements*.txt 釘的版本和雜湊鎖定檔一致。

實際安裝的是 *.lock；Dependabot 只改 requirements*.txt，沒重編鎖定檔就合併時，
CI 會照舊鎖定檔安裝而全部通過，升級卻沒有生效。這支檢查讓那種 PR 失敗。
修法：UPGRADE_PACKAGES="套件名" scripts/compile_requirements.sh
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PIN = re.compile(r"^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?==([^\s;\\#]+)", re.MULTILINE)
# torch／torchaudio 鎖在另一份檔案（PyTorch CPU index，版本帶 +cpu）。
TORCH = {"torch", "torchaudio"}


def pins(name):
    text = (ROOT / name).read_text(encoding="utf-8")
    return {re.sub(r"[-_.]+", "-", pkg).lower(): version.split("+")[0] for pkg, version in PIN.findall(text)}


def unpinned_lines(name):
    """來源檔裡看不懂的行（>=、多餘空白、沒寫版本）：不能默默略過，否則等於沒檢查。"""
    bad = []
    for raw in (ROOT / name).read_text(encoding="utf-8").splitlines():
        line = raw.split("#")[0].strip()
        if line and line != "-r requirements.txt" and not PIN.match(line):
            bad.append(f"{name}：這行不是「套件==版本」的寫法，無法檢查：{line}")
    return bad


def find_problems():
    prod = pins("requirements.txt")
    dev = {**prod, **pins("requirements-dev.txt")}
    torch = {k: v for k, v in prod.items() if k in TORCH}
    checks = [
        ("requirements.lock", {k: v for k, v in prod.items() if k not in TORCH}),
        ("requirements-dev.lock", {k: v for k, v in dev.items() if k not in TORCH}),
        ("requirements-torch.lock", torch),
    ]
    problems = unpinned_lines("requirements.txt") + unpinned_lines("requirements-dev.txt")
    for lock_name, wanted in checks:
        locked = pins(lock_name)
        if not wanted:
            problems.append(f"{lock_name}：來源檔沒有讀到任何版本，檢查本身可能壞了")
        for pkg, version in sorted(wanted.items()):
            if locked.get(pkg) != version:
                problems.append(f"{lock_name}：{pkg} 應為 {version}，實際是 {locked.get(pkg, '（沒有）')}")
    return problems


def main():
    # Windows 主控台預設 cp1252，印中文會直接出錯。
    sys.stdout.reconfigure(encoding="utf-8")
    problems = find_problems()
    for problem in problems:
        print(problem)
    if problems:
        print("鎖定檔和 requirements*.txt 不一致，請執行 scripts/compile_requirements.sh 重新產生。")
        return 1
    print("鎖定檔版本一致。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
