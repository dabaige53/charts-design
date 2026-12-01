import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { compile } from "tailwindcss";

// @wu-test type=integration | scope=共享 UI 样式 | protects=菜单、弹层和表单状态的 Tailwind 类缺少对应的属性选择器
test("generates the utilities for component states and menu scrolling", async () => {
  const variants = await readFile(new URL("./ui-variants.css", import.meta.url), "utf8");
  const compiler = await compile(`${variants}\n@utility state-probe { opacity: 1; }\n@tailwind utilities;`);
  const states = [
    "data-open",
    "data-closed",
    "has-data-checked",
    "data-selected",
    "data-disabled",
    "data-horizontal",
    "data-vertical",
  ];
  const css = compiler.build([...states.map((state) => `${state}:state-probe`), "no-scrollbar"]);

  for (const selector of [
    '[data-state="open"]',
    '[data-open]:not([data-open="false"])',
    '[data-state="closed"]',
    '[data-closed]:not([data-closed="false"])',
    '[data-state="checked"]',
    '[data-checked]:not([data-checked="false"])',
    '[data-selected="true"]',
    '[data-disabled]:not([data-disabled="false"])',
    '[data-orientation="horizontal"]',
    '[data-orientation="vertical"]',
  ]) {
    expect(css).toContain(selector);
  }
  expect(css).toContain("scrollbar-width: none");
  expect(css).toContain("::-webkit-scrollbar");
});
