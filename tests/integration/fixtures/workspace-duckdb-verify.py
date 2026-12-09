import csv, io, json, pathlib, sys, time, urllib.parse, urllib.request, urllib.error

folder = pathlib.Path(sys.argv[1])
urls = json.loads((folder / "urls.json").read_text())
fixture = json.loads((folder / "fixture.json").read_text())
results = {}


def request(url, args=None, token=None):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(
        url, data=None if args is None else json.dumps(args).encode(), headers=h
    )
    return urllib.request.urlopen(req, timeout=90)


for side in ["author", "reader"]:
    url = urls[side]
    if side == "author":
        parsed = urllib.parse.urlsplit(url)
        token = urllib.parse.parse_qs(parsed.fragment)["token"][0]
        api = urllib.parse.urlunsplit(
            (parsed.scheme, parsed.netloc, "/api/tools/", "", "")
        )
        document = json.load(
            request(api + "dashboard_get", {"dashboardId": "sales"}, token)
        )["document"]
    else:
        token = None
        document = json.load(request(url + "document.json"))
        api = url + document["dataQueryEndpoint"] + "/"
    result = []
    for index, month in enumerate(("2026-01-01", "2026-02-01")):
        filters = [
            dict(filter, values=[month]) for filter in document["manifest"]["filters"]
        ]
        args = dict(
            componentIds=["revenue", "transactions", "detail"],
            expectedRevision=document["revision"],
            dataVersion=document["dataVersion"],
            filters=filters,
            responseMode="patch",
            dashboardId=document["id"],
        )
        work = json.load(request(api + "dashboard_view", args, token))["computed"]
        revenue = int(
            work["components"]["revenue"]["value"].split()[0].replace(",", "")
        )
        assert revenue == fixture["totals"][index]
        assert work["tables"]["detail"]["totalRows"] == fixture["counts"][index]
        result.append(
            dict(
                month=month, revenue=revenue, rows=work["tables"]["detail"]["totalRows"]
            )
        )
    results[side] = result
    if side == "reader":
        start = time.monotonic()
        args = dict(
            componentId="detail",
            expectedRevision=document["revision"],
            dataVersion=document["dataVersion"],
            filters=filters,
        )
        with request(api + "dataset_export", args) as data:
            size = int(data.headers["content-length"])
            reader = csv.DictReader(io.TextIOWrapper(data, encoding="utf-8-sig"))
            rows = 0
            total = 0
            for row in reader:
                assert row["month"] == "2026-02-01"
                total += int(row["amount"])
                rows += 1
        assert rows == fixture["counts"][1] and total == fixture["totals"][1]
        results["readerExport"] = {
            "rows": rows,
            "bytes": size,
            "sum": total,
            "elapsedMs": (time.monotonic() - start) * 1000,
        }
alt = urls["alternate"].rstrip("/").split("/")
main = urls["reader"].rstrip("/").split("/")
alt[-1] = main[-1]
try:
    request("/".join(alt) + "/document.json").close()
except urllib.error.HTTPError as error:
    assert error.code == 404
else:
    raise AssertionError("reader link crossed into another board")
results["wrongBoardKeyStatus"] = 404
(folder / "verification.json").write_text(json.dumps(results, indent=2) + "\n")
print(json.dumps(results))
