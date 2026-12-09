import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.request
from typing import IO

root = pathlib.Path(sys.argv[1])
url = json.loads((root / "urls.json").read_text())["reader"]
fixture = json.loads((root / "fixture.json").read_text())
command = [
    str(pathlib.Path.cwd() / "runtime-core/target/debug/charts-design-core"),
    "--project-root",
    str(root / "mcp-author"),
    "--runtime-root",
    str(root / "mcp-runtime"),
    "mcp",
    "--idle-timeout",
    "0",
]
started = time.perf_counter()
with subprocess.Popen(
    command,
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    env=dict(os.environ, CHARTS_STORAGE_BACKEND="local"),
) as child:
    stdin, stdout = child.stdin, child.stdout
    if stdin is None or stdout is None:
        child.terminate()
        raise RuntimeError("MCP stdin or stdout pipe is unavailable")
    writer: IO[str] = stdin
    reader: IO[str] = stdout

    def send(message):
        writer.write(json.dumps(dict(jsonrpc="2.0", **message)) + "\n")
        writer.flush()

    def rpc(message):
        send(message)
        reply = json.loads(reader.readline())
        if "error" in reply or reply["result"].get("isError"):
            raise RuntimeError(reply)
        return reply["result"]

    try:
        rpc(
            dict(
                id=1,
                method="initialize",
                params=dict(
                    protocolVersion="2025-06-18",
                    capabilities={},
                    clientInfo=dict(name="preview-timing", version="1"),
                ),
            )
        )
        send(dict(method="notifications/initialized"))
        preview = rpc(
            dict(
                id=2,
                method="tools/call",
                params=dict(
                    name="dashboard_preview",
                    arguments=dict(
                        dashboardId="sales", projectRoot=str(root / "mcp-author")
                    ),
                ),
            )
        )
        mcp_ms = (time.perf_counter() - started) * 1000
        result = preview.get("structuredContent") or json.loads(
            preview["content"][0]["text"]
        )
        assert (
            result.get("document")
            or result.get("browserLinks")
            or result.get("transport")
        )
    finally:
        child.terminate()
reader_started = time.perf_counter()
doc = json.load(urllib.request.urlopen(url + "document.json"))
body = json.dumps(
    dict(
        dashboardId=doc["id"],
        componentIds=["revenue", "transactions", "detail"],
        expectedRevision=doc["revision"],
        dataVersion=doc["dataVersion"],
        filters=doc["manifest"]["filters"],
        responseMode="patch",
    )
).encode()
req = urllib.request.Request(
    url + doc["dataQueryEndpoint"] + "/dashboard_view",
    data=body,
    headers={"Content-Type": "application/json"},
)
view = json.load(urllib.request.urlopen(req))
assert view["computed"]["tables"]["detail"]["totalRows"] == fixture["counts"][0]
result = dict(
    mcpPreviewMs=mcp_ms,
    readerConfigurationAndQueryMs=(time.perf_counter() - reader_started) * 1000,
)
(root / "preview-timing.json").write_text(json.dumps(result) + "\n")
print(result)
