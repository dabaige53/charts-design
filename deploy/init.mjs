import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length > 2) {
  throw Error("用法：bun run deploy:init（工作区由 CHARTS_WORKSPACE_CONFIG 配置）");
}

const directory = fileURLToPath(new URL(".", import.meta.url));
const config = resolve(directory, process.env.CHARTS_WORKSPACE_CONFIG || "workspace.json");
const envFile = resolve(directory, process.env.CHARTS_ENV_FILE || "charts.env");
for (const file of [config, envFile]) {
  if (!await Bun.file(file).exists()) throw Error("缺少工作区配置文件 " + file);
}
const child = Bun.spawn(["docker", "compose", "-f", "docker-compose.yml", "up", "-d", "--build", "--wait"], {
  cwd: directory, env: { ...process.env, CHARTS_WORKSPACE_CONFIG: config, CHARTS_ENV_FILE: envFile },
  stdin: "inherit", stdout: "inherit", stderr: "inherit",
});
process.exitCode = await child.exited;
