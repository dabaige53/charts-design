import assert from 'node:assert/strict';
import {Mcp} from '../fixtures/mcp-client.mjs';

// @wu-test type=integration | scope=远程作者 MCP 镜像 | protects=错误版本上线、鉴权失效或包内预览界面无法读取
const [base, commit, version] = process.argv.slice(2);
const response = await fetch(new URL('/health', base), {signal: AbortSignal.timeout(5000)});
assert.equal(response.status, 200, 'Remote author health check failed');
const health = await response.json();
assert.equal(health.ok, true);
assert.equal(health.role, 'workspace');
assert.equal(health.release.commit, commit);
assert.equal(health.release.version, version);

const denied = await fetch(new URL('/mcp', base), {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}',
  signal: AbortSignal.timeout(5000),
});
assert.equal(denied.status, 401, 'The author MCP must require a token');
await denied.body?.cancel();

const tokens = (process.env.CHARTS_SERVER_TOKENS ?? '').split(',').map(token => token.trim()).filter(Boolean);
assert(tokens.length > 0, 'An author MCP token is required');
let client;
for (const token of tokens) {
  const candidate = new Mcp(base, token);
  try {
    await candidate.initialize();
    client = candidate;
    break;
  } catch (error) {
    if (!error.message.startsWith('initialize: HTTP 401')) throw error;
  }
}
assert(client, 'The remote MCP rejected the configured author tokens');

const {tools} = await client.request('tools/list');
const preview = tools.find(tool => tool.name === 'dashboard_preview');
assert(preview, 'MCP did not advertise dashboard_preview');
assert(tools.some(tool => tool.name === 'dashboard_submit'), 'MCP did not advertise dashboard_submit');
const uri = preview._meta?.ui?.resourceUri;
assert(uri?.startsWith('ui://charts-design/'), 'The preview tool has no bundled UI resource');
const {contents} = await client.request('resources/read', {uri});
assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
assert(contents[0].text.includes('window.__chartsBoot='), 'The bundled MCP UI is incomplete');

console.log(JSON.stringify({role: health.role, storage: health.storage, commit, version, tools: tools.length, ui: uri}));
