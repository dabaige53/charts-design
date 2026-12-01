import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';

// Test subprocess for the container commands used by the published collector.
const [operation, ...args] = process.argv.slice(2);
const name = operation === 'create' ? args[args.indexOf('--name') + 1] : args.at(-1);
assert.match(name, /^charts-collector-[a-f0-9-]{36}$/);
const state = path.join(process.env.CHARTS_TEST_CONTAINER_DIR, name + '.json');
const save = value => writeFileSync(state, JSON.stringify(value));

if (operation === 'create') {
  const runRoot = realpathSync(path.dirname(process.env.CHARTS_TEST_CONTAINER_DIR));
  const mounts = args.flatMap((arg, i) => arg === '--mount' ? [args[i + 1]] : []);
  const sourceFor = (destination) => {
    const mount = mounts.find(value => value.split(',').includes('dst=' + destination));
    const source = mount?.split(',').find(value => value.startsWith('src='))?.slice(4);
    assert.ok(source?.startsWith(runRoot + path.sep));
    return source;
  };
  const workspace = sourceFor('/workspace');
  const output = sourceFor('/output');
  const [program, , ...command] = args.slice(args.indexOf('--entrypoint') + 1);
  const entry = command.pop();
  assert.equal(program, '/bin/sh');
  assert.ok(entry.startsWith('/workspace/'));
  save({workspace, output, program, command: [...command, path.join(workspace, entry.slice('/workspace/'.length))]});
} else if (operation === 'rm') {
  rmSync(state, {force: true});
} else {
  const container = JSON.parse(readFileSync(state, 'utf8'));
  if (operation === 'start') {
    const result = spawnSync(container.program, container.command, {
      cwd: container.workspace,
      env: {PATH: '/usr/bin:/bin', CHARTS_TEST_OUTPUT: container.output},
      stdio: 'ignore',
    });
    if (result.error) throw result.error;
    save({...container, exitCode: result.status ?? 1});
  } else {
    assert.equal(operation, 'inspect');
    assert.ok(Number.isInteger(container.exitCode));
    console.log('exited ' + container.exitCode);
  }
}
