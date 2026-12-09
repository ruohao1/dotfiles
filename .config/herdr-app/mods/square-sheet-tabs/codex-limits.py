import asyncio
from contextlib import suppress
import json


WINDOWS = {300: "5h", 10080: "Weekly"}


def usage_windows(result):
    limits = (result.get("rateLimitsByLimitId") or {}).get("codex")
    if limits is None:
        limits = result.get("rateLimits") or {}
        if limits.get("limitId") not in (None, "codex"):
            return []

    usage = {}
    for window in (limits.get("primary"), limits.get("secondary")):
        if not window:
            continue
        minutes = window.get("windowDurationMins")
        used = window.get("usedPercent")
        if minutes in WINDOWS and type(used) is int:
            reset = window.get("resetsAt")
            usage[minutes] = {
                "label": WINDOWS[minutes],
                "remaining": max(0, min(100, 100 - used)),
                "resetsAt": reset if type(reset) is int and reset > 0 else None,
            }

    return [usage[minutes] for minutes in WINDOWS if minutes in usage]


async def send(process, request):
    process.stdin.write((json.dumps(request) + "\n").encode())
    await process.stdin.drain()
    request_id = request.get("id")
    if request_id is None:
        return

    while line := await process.stdout.readline():
        reply = json.loads(line)
        if reply.get("id") == request_id:
            if "result" in reply:
                return reply["result"]
            break
    raise RuntimeError("Codex did not answer the usage request")


async def read_usage():
    process = await asyncio.create_subprocess_exec(
        "codex", "app-server", "--listen", "stdio://",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        async with asyncio.timeout(6):
            await send(process, {
                "id": 1, "method": "initialize",
                "params": {"clientInfo": {"name": "herdr-square", "version": "1.0.0"}},
            })
            await send(process, {"method": "initialized"})
            result = await send(process, {"id": 2, "method": "account/rateLimits/read"})
            return usage_windows(result)
    finally:
        with suppress(ProcessLookupError):
            process.kill()
        await process.communicate()


if __name__ == "__main__":
    try:
        print(json.dumps(asyncio.run(read_usage())))
    except (OSError, RuntimeError, ValueError):
        raise SystemExit("Codex usage unavailable") from None
