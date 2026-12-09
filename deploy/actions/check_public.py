import json
import re
import sys
import time
from urllib.error import URLError
from urllib.request import Request, urlopen


def get(path):
    request = Request("https://wao.wayuwa.cn/" + path, headers={"Cache-Control": "no-cache"})
    with urlopen(request, timeout=10) as response:
        return response.read(2 * 1024 * 1024).decode()


def check(sha):
    for attempt in range(12):
        try:
            html = get("?release=" + sha)
            releases = set(re.findall(r"/releases/([0-9a-f]{40})/", html))
            ready = json.loads(get("api/edge/ready"))
            if releases == {sha} and ready["code"] == 0 and ready["data"]["protocol"] == 1:
                return
        except (URLError, TimeoutError, ValueError, KeyError):
            pass
        if attempt < 11:
            time.sleep(5)
    raise SystemExit("Public release or gateway readiness did not match")


if __name__ == "__main__":
    check(sys.argv[1])
