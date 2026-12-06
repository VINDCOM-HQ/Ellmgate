import base64
import hashlib
import json
import os
import re
import stat
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

CONTEXT = json.load(open(sys.argv[1]))
SAFE_HOSTS = {"example.com"}
RESULTS = []
ENGINE_CLIENT = "tui/0.1.0+e2e; api=1; rev=1"


def fingerprint(value):
    return "sha:" + hashlib.sha256(value.encode()).hexdigest()[:10]


def redact(text, *hosts):
    for host in hosts:
        if host:
            text = text.replace(host, "<" + fingerprint(host) + ">")
    return text


def record(name, passed, evidence):
    RESULTS.append((name, passed))
    print(("PASS " if passed else "FAIL ") + name + " :: " + evidence, flush=True)


def request(method, url, body=None, headers=None, timeout=60):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if data is not None:
        req.add_header("content-type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def admin(method, path, body=None):
    session = CONTEXT["session"]
    headers = {
        "Cookie": "__session=" + session["sessionId"],
        "X-CSRF-Token": session["csrfToken"],
        "Origin": CONTEXT["admin_url"],
    }
    status, raw = request(method, CONTEXT["admin_url"] + path, body, headers)
    return status, json.loads(raw) if raw else None


def engine(method, path, body=None, timeout=60):
    token = base64.b64encode(("ellmgate:" + CONTEXT["engine_password"]).encode()).decode()
    headers = {
        "Authorization": "Basic " + token,
        "x-ellmgate-client": ENGINE_CLIENT,
        "x-ellmgate-workspace": urllib.parse.quote(CONTEXT["directory"], safe=""),
    }
    status, raw = request(method, CONTEXT["engine_url"] + path, body, headers, timeout)
    return status, json.loads(raw) if raw else None


def verdict(host):
    status, body = admin("POST", "/api/v1/web-search/test-domain", {"target": host})
    if status != 200:
        raise SystemExit("test-domain failed with HTTP %d" % status)
    return body["data"]


def activity(size=20):
    status, body = admin("GET", "/api/v1/web-search/activity?limit=%d" % size)
    if status != 200:
        raise SystemExit("web access activity failed with HTTP %d" % status)
    return body["data"]


def approve_pending(stop, session_id):
    while not stop.is_set():
        status, pending = engine("GET", "/api/v1/approvals")
        for item in (pending or {}).get("items", []):
            if item.get("sessionId") == session_id:
                engine("POST", "/api/v1/approvals/%s/decision" % item["id"], {"decision": "allow_once"})
        time.sleep(0.5)


def turn(session_id, text):
    stop = threading.Event()
    helper = threading.Thread(target=approve_pending, args=(stop, session_id), daemon=True)
    helper.start()
    try:
        body = {
            "model": {"providerId": "openai-compatible", "modelId": "mock-model"},
            "blocks": [{"type": "text", "text": text}],
        }
        status, message = engine("POST", "/api/v1/sessions/%s/messages" % session_id, body, timeout=240)
    finally:
        stop.set()
        helper.join()
    tools = [block for block in message.get("blocks", []) if block.get("type") == "tool_call"]
    if status != 200 or not tools:
        return None, "", message.get("error")
    progress = tools[-1]["progress"]
    return progress["status"], str(progress.get("output") or progress.get("errorMessage") or ""), None


def tool_call(session_id, name, args):
    return turn(session_id, "TOOL:%s %s" % (name, json.dumps(args)))


def managed_web_search():
    status, settings = engine("GET", "/api/v1/settings/effective")
    return (settings or {}).get("document", {}).get("webSearch", {})


def pack_file(sha):
    return os.path.join(CONTEXT["managed_dir"], "web-categories", sha + ".pack")


def mode_of(path):
    return stat.S_IMODE(os.stat(path).st_mode)


def check_pack(label, sha):
    path = pack_file(sha)
    if not os.path.isfile(path):
        return False, label + " pack missing"
    digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
    directory = os.path.dirname(path)
    passed = digest == sha and mode_of(path) == 0o600 and mode_of(directory) == 0o700
    return passed, "%s sha256 %s matches=%s file=%o dir=%o" % (label, sha[:12], digest == sha, mode_of(path), mode_of(directory))


def find_category_host(category, queries):
    for query in queries:
        url = CONTEXT["searxng_url"] + "/search?" + urllib.parse.urlencode({"q": query, "format": "json", "safesearch": "0"})
        with urllib.request.urlopen(url, timeout=60) as response:
            results = json.load(response).get("results", [])
        for result in results:
            host = urllib.parse.urlsplit(result["url"]).hostname
            if not host:
                continue
            data = verdict(host)
            if data["verdict"] == "blocked_category" and data["blockingCategory"]["id"] == category:
                return host
    return None


def new_session():
    status, body = engine("POST", "/api/v1/sessions", {})
    return body["id"]


def check_category_flow(session_id, host):
    status, output, error = tool_call(session_id, "websearch", {"query": CONTEXT["search_query"], "numResults": 20})
    withheld = [line for line in output.splitlines() if "withheld" in line.lower()]
    hosts = sorted({urllib.parse.urlsplit(url).hostname for url in re.findall(r"https?://[^\s)>\]]+", output)} - {None})
    leaked = [fingerprint(h) for h in hosts if verdict(h)["outcome"] != "allow"]
    count = int(re.search(r"(\d+) results? (?:was|were) withheld", " ".join(withheld)).group(1)) if withheld else 0
    record(
        "websearch via gateway withholds blocked categories",
        status == "succeeded" and count > 0 and not leaked,
        "status=%s result_hosts=%d withheld=%d blocked_hosts_returned=%s" % (status, len(hosts), count, leaked),
    )

    before = [event for event in activity(50) if event["kind"] == "fetch" and event["host"] == host]
    status, output, error = tool_call(session_id, "webfetch", {"url": "https://%s/" % host})
    after = [event for event in activity(50) if event["kind"] == "fetch" and event["host"] == host]
    record(
        "webfetch of a category domain is refused locally with the category named",
        status == "failed" and "(blocked category: Gambling)" in output and len(after) == len(before),
        "status=%s gateway_fetch_events_for_host=%d output=%s" % (status, len(after), redact(output, host)),
    )

    status, output, error = tool_call(session_id, "webfetch", {"url": "https://example.com/"})
    fetched = [event for event in activity(10) if event["kind"] == "fetch" and event["host"] == "example.com"]
    record(
        "webfetch of an allowed page goes through the gateway",
        status == "succeeded" and "<<<web_content" in output and bool(fetched),
        "status=%s chars=%d gateway_fetch_event=%s" % (status, len(output), bool(fetched)),
    )

    status, output, error = tool_call(session_id, "bash", {"command": "curl -sS -m 10 https://%s/ -o /dev/null" % host, "description": "probe"})
    time.sleep(3)
    reported = [
        event for event in activity(20)
        if event["kind"] == "shell_egress" and event["host"] == host
        and event["detail"] == "client_reported:category:gambling" and event["userSubject"] == CONTEXT["user_id"]
    ]
    record(
        "bash refuses curl to a category domain and reports it",
        status == "failed" and output.startswith("This command was not run") and bool(reported),
        "status=%s activity_event=%s output=%s" % (status, bool(reported), redact(output, host)),
    )


def feed_hosts(sha, text, limit):
    pack = open(pack_file(sha), "rb").read()
    offset = 10
    for _ in range(struct.unpack("<HHH", pack[4:10])[2]):
        offset += 1 + pack[offset]
    count = struct.unpack("<I", pack[offset:offset + 4])[0]
    offset += 4
    keys = {struct.unpack("<Q", pack[offset + 13 * i:offset + 13 * i + 8])[0] for i in range(count)}
    chosen = []
    for line in text.splitlines():
        domain = line.strip().lower()
        if not domain or domain.startswith("#"):
            continue
        if int.from_bytes(hashlib.sha256(domain.encode()).digest()[:8], "big") in keys and verdict(domain)["verdict"] == "blocked_threat_feed":
            chosen.append(domain)
        if len(chosen) >= limit:
            break
    return chosen


def existing_feed_ids():
    status, body = admin("GET", "/api/v1/web-search/threat-feeds")
    data = body["data"] if status == 200 else {}
    feeds = data.get("feeds", data) if isinstance(data, dict) else data
    return [feed["id"] for feed in feeds if isinstance(feed, dict) and "id" in feed]


def wait_for_engine_feed(predicate, limit=180):
    started = time.time()
    while time.time() - started < limit:
        if predicate(managed_web_search().get("threatFeedPack")):
            return time.time() - started
        time.sleep(5)
    return None


def check_threat_feed(session_id):
    for feed_id in existing_feed_ids():
        admin("DELETE", "/api/v1/web-search/threat-feeds/%s" % feed_id)
    cleared = wait_for_engine_feed(lambda current: current is None)
    record(
        "engine drops the threat feed after it is removed in the console",
        cleared is not None,
        "cleared after %.0fs" % (cleared if cleared is not None else -1),
    )
    before = managed_web_search().get("threatFeedPack")
    status, body = admin("POST", "/api/v1/web-search/threat-feeds", {"name": "engine e2e feed", "url": CONTEXT["feed_url"], "format": "domains"})
    feed_id = body["data"]["id"]
    status, body = admin("POST", "/api/v1/web-search/threat-feeds/%s/fetch" % feed_id)
    pending = (body["data"]["feed"].get("pending") or {}).get("sha256")
    admin("POST", "/api/v1/web-search/threat-feeds/%s/activate" % feed_id)
    started = time.time()
    picked = None
    while time.time() - started < 180:
        current = managed_web_search().get("threatFeedPack")
        if current and current.get("sha256") == pending and os.path.isfile(pack_file(pending)):
            picked = time.time() - started
            break
        time.sleep(5)
    passed, evidence = check_pack("threat feed", pending) if picked is not None else (False, "not picked up")
    record(
        "engine picks up an activated threat feed on its own config refresh",
        before is None and picked is not None and passed,
        "before=%s after=%.0fs %s" % (before, picked or -1, evidence),
    )
    if picked is None:
        return
    with urllib.request.urlopen(CONTEXT["feed_url"], timeout=60) as response:
        hosts = feed_hosts(pending, response.read().decode(), 1)
    if not hosts:
        record("threat feed domain blocked", False, "no feed host resolved")
        return
    host = hosts[0]
    status, output, error = tool_call(session_id, "webfetch", {"url": "https://%s/" % host})
    record(
        "webfetch refuses a threat feed domain",
        status == "failed" and "(listed by a threat intelligence feed)" in output,
        "host=%s output=%s" % (fingerprint(host), redact(output, host)),
    )
    status, output, error = tool_call(session_id, "bash", {"command": "curl -sS -m 10 https://%s/ -o /dev/null" % host, "description": "probe"})
    record(
        "bash refuses a threat feed domain",
        status == "failed" and "(listed by a threat intelligence feed)" in output,
        "host=%s output=%s" % (fingerprint(host), redact(output, host)),
    )


def check_sandbox(session_id, host):
    admin("POST", "/api/v1/sandbox-policies", {
        "scope": "user", "scopeId": CONTEXT["user_id"], "mode": "workspace",
        "allowNetwork": True, "allowHosts": [], "allowPaths": [], "reason": "engine e2e",
    })
    engine("POST", "/api/v1/provisioning/refresh")
    encoded = base64.b64encode(host.encode()).decode()
    via_proxy = (
        "python3 -c \"import base64,urllib.request;h=base64.b64decode('%s').decode();"
        "print('STATUS',urllib.request.urlopen('https://'+h+'/',timeout=10).status)\" 2>&1 | tail -1" % encoded
    )
    status, output, error = tool_call(session_id, "bash", {"command": via_proxy, "description": "proxy probe"})
    record(
        "sandboxed python to a category domain is refused by the netproxy",
        "403" in output and "(blocked category: Gambling)" in output,
        "status=%s output=%s" % (status, redact(output, host).replace("\n", " | ")),
    )
    direct = (
        "python3 -c \"import base64,urllib.request as u;h=base64.b64decode('%s').decode();"
        "o=u.build_opener(u.ProxyHandler({}))\ntry:\n  print('STATUS',o.open('https://'+h+'/',timeout=10).status)\n"
        "except Exception as e:\n  print('ERR',type(e).__name__,str(e).replace(h,'<host>'))\"" % encoded
    )
    status, output, error = tool_call(session_id, "bash", {"command": direct, "description": "direct probe"})
    record(
        "sandboxed python bypassing the proxy is refused at the network layer",
        "Operation not permitted" in output,
        "status=%s output=%s" % (status, redact(output, host).strip()),
    )
    control = "python3 -c \"import urllib.request;print('STATUS',urllib.request.urlopen('https://example.com/',timeout=10).status)\" 2>&1 | tail -1"
    status, output, error = tool_call(session_id, "bash", {"command": control, "description": "control"})
    record("sandboxed python to an allowed page works through the netproxy", "STATUS 200" in output, "output=%s" % output.strip())


def main():
    web = managed_web_search()
    passed, evidence = check_pack("category", web["categoryPack"]["sha256"])
    record("engine downloaded and verified the category pack by hash", passed, evidence)
    host = find_category_host("gambling", CONTEXT["category_queries"])
    if host is None:
        record("find a gambling category host", False, "no candidate")
        return 1
    print("category host under test: " + fingerprint(host), flush=True)
    session_id = new_session()
    check_category_flow(session_id, host)
    if CONTEXT.get("feed_url"):
        check_threat_feed(session_id)
    if sys.platform == "darwin" and CONTEXT.get("sandbox"):
        check_sandbox(session_id, host)
    failed = [name for name, ok in RESULTS if not ok]
    print("SUMMARY %d passed, %d failed" % (len(RESULTS) - len(failed), len(failed)), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
