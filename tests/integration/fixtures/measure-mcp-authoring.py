"""Measure equivalent new-dashboard and title-edit calls on two Runtime binaries."""

import argparse
from collections.abc import Iterator
from contextlib import contextmanager
import json
import os
from pathlib import Path
from statistics import median
import subprocess
import tempfile
import time
from typing import Any

import tiktoken


@contextmanager
def connect(binary: Path, directory: Path) -> Iterator[Any]:
    project = directory / "author"
    command = [
        str(binary), "--project-root", str(project), "--runtime-root", str(directory / "runtime"),
        "mcp", "--idle-timeout", "0",
    ]
    environment = dict(os.environ, CHARTS_STORAGE_BACKEND="local", CHARTS_PACKAGE_ROOT=str(Path.cwd()))
    with subprocess.Popen(
        command, env=environment, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as process:
        sender, receiver = process.stdin, process.stdout
        assert sender is not None and receiver is not None
        request_id = 0

        def send(method: str, params: dict[str, Any], notification: bool = False) -> Any:
            nonlocal request_id
            message: dict[str, Any] = {"jsonrpc": "2.0", "method": method, "params": params}
            if not notification:
                request_id += 1
                message["id"] = request_id
            sender.write(json.dumps(message, separators=(",", ":")) + "\n")
            sender.flush()
            if notification:
                return None
            while line := receiver.readline():
                reply = json.loads(line)
                if reply.get("id") != request_id:
                    continue
                if "error" in reply or reply["result"].get("isError"):
                    raise RuntimeError(f"{method} failed: {reply}")
                return reply["result"]
            raise RuntimeError(f"MCP stopped while handling {method}")

        try:
            send("initialize", {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": {"name": "authoring-benchmark", "version": "1"},
            })
            send("notifications/initialized", {}, notification=True)
            yield send
        finally:
            process.terminate()


def token_count(value: Any) -> int:
    payload = value if isinstance(value, str) else json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    return len(tiktoken.get_encoding("o200k_base").encode_ordinary(payload))


def sample(
    binary: Path, operations: list[dict[str, Any]], focused: bool, project_file: bool = False
) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="charts-authoring-") as temp:
        directory = Path(temp)
        project = directory / "author"
        dataset = next(operation for operation in operations if operation["op"] == "put_dataset")
        rows = dataset["rows"]
        if project_file:
            project.mkdir()
            filename = "sales.jsonl"
            (project / filename).write_text(
                "".join(json.dumps(row, separators=(",", ":")) + "\n" for row in rows)
            )
            file_dataset = {key: value for key, value in dataset.items() if key != "rows"}
            file_dataset.update(op="put_dataset_file", file=filename)
            operations = [file_dataset if operation is dataset else operation for operation in operations]
        result = {}
        revision = None
        for task, mutations in (("create", operations), ("edit", [{"op": "set_title", "value": "Monthly sales"}])):
            with connect(binary, directory) as send:
                schema_uri = "charts://contract"
                if focused:
                    ops = ",".join(dict.fromkeys(mutation["op"] for mutation in mutations))
                    schema_uri += f"?tools=dashboard_submit&operations={ops}"
                arguments = {"dashboardId": "sales", "operations": mutations, "projectRoot": str(project)}
                if revision is None:
                    arguments["createTitle"] = "Sales"
                else:
                    arguments["expectedRevision"] = revision
                started = time.perf_counter()
                schema = send("resources/read", {"uri": schema_uri})["contents"][0]["text"]
                schema_ms = (time.perf_counter() - started) * 1000
                started = time.perf_counter()
                reply = send("tools/call", {"name": "dashboard_submit", "arguments": arguments})
                submit_ms = (time.perf_counter() - started) * 1000
                receipt = reply.get("structuredContent") or json.loads(reply["content"][0]["text"])
                assert receipt["ok"]
                revision = receipt["revision"]
                view = send("tools/call", {"name": "dashboard_get", "arguments": {
                    "dashboardId": "sales", "projectRoot": str(project), "dataMode": "local",
                }})
                document = view.get("structuredContent") or json.loads(view["content"][0]["text"])
                manifest = document["document"]["manifest"]
                assert manifest["title"] == ("Sales" if task == "create" else "Monthly sales")
                assert set(manifest["components"]) == {"detail", "revenue"}
                reference = document["document"]["snapshot"]["datasetRefs"]["sales"]
                assert reference["rowCount"] == len(rows)
                result[task] = {
                    "schemaMs": schema_ms, "submitMs": submit_ms, "operationMs": schema_ms + submit_ms,
                    "schemaTokens": token_count(schema),
                    "payloadTokens": token_count(schema) + token_count(arguments) + token_count(receipt),
                    "datasetVersion": reference["version"],
                }
        return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("current", type=Path)
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--project-file", action="store_true", help="Use the current build's JSONL submission path")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be at least 1")
    rows = [{"month": f"2026-{i % 12 + 1:02d}-01", "amount": i % 100 + 1} for i in range(6000)]
    fields = {"month": {"type": "date"}, "amount": {"type": "number"}}
    operations = [
        {"op": "put_source", "id": "input", "value": {"kind": "fixture", "name": "Synthetic booking ledger"}},
        {"op": "put_dataset", "id": "sales", "meta": {"sourceId": "input", "fields": fields}, "rows": rows},
        {"op": "put_metric", "id": "revenue", "value": {
            "datasetId": "sales", "field": "amount", "aggregation": "sum",
            "label": "Revenue", "unit": "CNY", "definition": "Sum of amount",
        }},
        {"op": "put_component", "id": "detail", "value": {"kind": "table", "title": "Detail", "datasetId": "sales"}},
        {"op": "put_component", "id": "revenue", "value": {
            "kind": "kpi", "title": "Revenue", "datasetId": "sales", "measures": ["revenue"],
        }},
    ]
    samples: dict[str, list[dict[str, Any]]] = {"baseline": [], "current": []}
    for _ in range(args.runs):
        baseline = sample(args.baseline.resolve(), operations, focused=False)
        current = sample(args.current.resolve(), operations, focused=True, project_file=args.project_file)
        assert len({run[task]["datasetVersion"] for run in (baseline, current) for task in ("create", "edit")}) == 1
        samples["baseline"].append(baseline)
        samples["current"].append(current)
    medians = {
        name: {
            task: {
                metric: median(run[task][metric] for run in runs)
                for metric in runs[0][task] if metric != "datasetVersion"
            }
            for task in ("create", "edit")
        }
        for name, runs in samples.items()
    }
    print(json.dumps({
        "rows": len(rows), "runs": args.runs, "projectFile": args.project_file,
        "medians": medians, "samples": samples,
    }, indent=2))


if __name__ == "__main__":
    main()
