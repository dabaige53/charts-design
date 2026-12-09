import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const steps = ['native:dev', 'ui:prepare'];
const codes = await Promise.all(steps.map(step => Bun.spawn({
  cmd: [process.execPath, 'run', step],
  cwd: root,
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
}).exited));
const failed = steps.filter((_, index) => codes[index] !== 0);
if (failed.length) throw Error(`构建未完成：${failed.join('、')}`);
