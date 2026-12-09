import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

root = pathlib.Path(sys.argv[1])
repo = pathlib.Path.cwd()
binary = repo / "runtime-core/target/debug/charts-design-core"
env = dict(
    os.environ,
    CHARTS_STORAGE_BACKEND="local",
    CHARTS_PUBLICATION_TARGETS=str(root / "targets.json"),
    CHARTS_BENCH_TOKEN="charts-duckdb-perf-local-token",
)


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


port_number = port()
base = f"http://127.0.0.1:{port_number}"
(root / "server.json").write_text(
    json.dumps(
        dict(
            listen=f"127.0.0.1:{port_number}",
            publicUrl=base,
            root=str(root / "publication"),
            runRoot=str(root / "publication-runtime"),
            serviceUid=os.getuid(),
            managerTokenEnv="CHARTS_BENCH_TOKEN",
        )
    )
)
(root / "targets.json").write_text(
    json.dumps(
        dict(
            defaultWorkspace="local",
            workspaces={"local": {"url": base, "tokenEnv": "CHARTS_BENCH_TOKEN"}},
        )
    )
)
log = (root / "server.log").open("w")
publication = subprocess.Popen(
    [binary, "publication-server", "--config", root / "server.json"],
    env=env,
    stdout=log,
    stderr=log,
)
author = None
try:
    for _ in range(100):
        if publication.poll() is not None:
            raise RuntimeError((root / "server.log").read_text())
        try:
            urllib.request.urlopen(base + "/health", timeout=0.5).close()
            break
        except OSError:
            time.sleep(0.1)
    args = [
        binary,
        "--runtime-root",
        root / "author-runtime",
        "--project-root",
        root / "author",
    ]

    def call(tool, payload):
        proc = subprocess.run(
            [*args, "call", tool, "--json-file", "-"],
            input=json.dumps(payload),
            capture_output=True,
            encoding="utf8",
            env=env,
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr or proc.stdout)
        return json.loads(proc.stdout)

    published = []
    for draft in json.loads((root / "fixture.json").read_text())["boards"]:
        preview = call("workspace_preview", {**draft, "summaryOnly": True})
        start = time.monotonic()
        receipt = call(
            "workspace_publish",
            {**draft, "previewToken": preview["previewToken"], "encoding": "gzip"},
        )
        published.append(
            dict(url=receipt["viewUrl"], publishMs=(time.monotonic() - start) * 1000)
        )
        print(
            "Published",
            draft["dashboardId"],
            round(published[-1]["publishMs"]),
            flush=True,
        )
    shutil.copytree(root / "author", root / "mcp-author")
    author = subprocess.Popen(
        [*args, "serve", "--port", "0", "--dashboard", "sales", "--idle-timeout", "0"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=log,
        text=True,
    )
    if author.stdout is None:
        raise RuntimeError("Author preview stdout pipe is unavailable")
    author_url = json.loads(author.stdout.readline())["url"]
    (root / "urls.json").write_text(
        json.dumps(
            dict(
                author=author_url,
                reader=published[0]["url"],
                alternate=published[1]["url"],
                publishMs=published[0]["publishMs"],
            )
        )
    )
    print("Both page servers ready", flush=True)
    author.wait()
finally:
    if author is not None:
        author.terminate()
    publication.terminate()
