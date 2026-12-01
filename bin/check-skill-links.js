// Each published skill must work with only its own directory installed.
const fs = require('node:fs');
const path = require('node:path');
const skills = path.resolve(__dirname, '../skills');
let checked = 0;
const failures = [];
for (const entry of fs.readdirSync(skills, {withFileTypes: true})) {
  if (!entry.isDirectory()) continue;
  const root = path.join(skills, entry.name);
  const files = fs.readdirSync(root, {recursive: true});
  if (!files.includes('SKILL.md')) failures.push(`${entry.name}: missing SKILL.md`);
  for (const file of files.filter(file => file.endsWith('.md'))) {
    const label = path.join(entry.name, file);
    if (file !== 'SKILL.md' && path.basename(file) === 'SKILL.md') failures.push(`${label}: nested skill`);
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/```[^\n]*\n[\s\S]*?```/g, '');
    for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1].replace(/^<|>$/g, '').split('#')[0];
      if (!target || /^[a-z][a-z\d+.-]*:/i.test(target)) continue;
      checked++;
      const resolved = path.resolve(root, path.dirname(file), decodeURIComponent(target));
      if (!fs.existsSync(resolved)) failures.push(`${label}: missing ${target}`);
      else if (!fs.realpathSync(resolved).startsWith(root + path.sep)) failures.push(`${label}: link outside this skill: ${target}`);
    }
  }
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else console.log(`Skill file links passed (${checked} links; anchors not checked).`);
