from pathlib import Path
from runpy import run_path


usage_windows = run_path(str(Path(__file__).with_name("codex-limits.py")))["usage_windows"]

weekly = {"windowDurationMins": 10080, "usedPercent": 37, "resetsAt": 1796508660}
five_hours = {"windowDurationMins": 300, "usedPercent": 10}
assert usage_windows({"rateLimits": {"limitId": "codex", "primary": weekly}}) == [
    {"label": "Weekly", "remaining": 63, "resetsAt": 1796508660},
]
assert usage_windows({
    "rateLimits": {"limitId": "codex_other", "primary": weekly},
    "rateLimitsByLimitId": {"codex": {"primary": weekly, "secondary": five_hours}},
}) == [
    {"label": "5h", "remaining": 90, "resetsAt": None},
    {"label": "Weekly", "remaining": 63, "resetsAt": 1796508660},
]
assert usage_windows({
    "rateLimits": {"primary": {"windowDurationMins": 300, "usedPercent": 100, "resetsAt": 0}},
}) == [{"label": "5h", "remaining": 0, "resetsAt": None}]
assert usage_windows({"rateLimits": {"limitId": "codex_other", "primary": weekly}}) == []
assert usage_windows({"rateLimits": {"primary": {"windowDurationMins": 300}}}) == []
