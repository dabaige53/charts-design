import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();

// @wu-test type=integration | scope=工作区发布镜像 | protects=交付作者服务、匿名读取目录、缺少整张看板的接收入口或预览资源
async function check(base, token, commit) {
  let health;
  for (let attempt = 0; attempt < 60; attempt++) {
    health = await fetch(base + "/health").catch(() => null);
    if (health?.ok) break;
    await wait(500);
  }
  assert(health?.ok);
  const status = await health.json();
  assert.equal(status.role, "publication");
  if (commit) assert.equal(status.release.commit, commit);
  assert.equal((await fetch(base + "/api/dashboards")).status, 404);
  const result = await fetch(base + "/api/dashboards", { headers: { Authorization: "Bearer " + token } });
  assert.equal(result.status, 200);
  assert(Array.isArray((await result.json()).dashboards));
  assert.equal((await fetch(base + "/edit/test")).status, 404);
  assert.equal((await fetch(base + "/mcp")).status, 404);
  const endpoint = base + "/api/dashboards/smoke";
  assert.equal((await fetch(endpoint, { method: "PUT" })).status, 404);
  const rejected = await fetch(endpoint, {
    method: "PUT",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(rejected.status, 404);
}

const { values } = parseArgs({ options: Object.fromEntries(["image","commit","url","token"].map(k => [k, { type:"string" }])) });
if (values.image) {
  const token = randomBytes(32).toString("hex");
  const container = docker("run","-d","-p","127.0.0.1::8000","-e","CHARTS_PUBLISH_TOKEN="+token,values.image);
  try {
    const port = docker("port",container,"8000/tcp").split(":").pop();
    await check("http://127.0.0.1:"+port,token,values.commit);
    assert.notEqual(docker("exec",container,"id","-u"),"0");
    for (const file of ["preview.js","app.css"]) docker("exec",container,"test","-s","/app/preview/"+file);
  } finally { docker("rm","-fv",container); }
} else {
  assert(values.url && values.token);
  await check(values.url.replace(/\/$/, ""),values.token,values.commit);
}
