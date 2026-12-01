#!/usr/bin/env python3
"""按指标卡名称或编号输出 Charts Design MCP 组件声明。"""

import argparse
import json
import sys
import unicodedata
from pathlib import Path


def normalize(text):
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", nargs="?", help="指标卡名称、名称片段或 mc 编号")
    parser.add_argument("--list", action="store_true", help="列出可用编号和名称")
    parser.add_argument("--info", action="store_true", help="返回含用途、字段和绑定说明的完整 JSON")
    args = parser.parse_args()
    if args.list and (args.name is not None or args.info):
        parser.error("--list 单独使用")
    if not args.list and not normalize(args.name or ""):
        parser.error("请输入指标卡名称，或用 --list 查看清单")

    catalog = Path(__file__).resolve().parents[1] / "references" / "kpi-cards.json"
    cards = json.loads(catalog.read_text(encoding="utf-8"))
    if args.list:
        for code, card in cards.items():
            print(f"{code}\t{card['name']}")
        return

    query = normalize(args.name)
    matches = [code for code, card in cards.items() if query in (code, normalize(card["name"]))]
    if not matches:
        matches = [code for code, card in cards.items() if query in normalize(card["name"])]
    if not matches:
        parser.error(f"未找到“{args.name}”，用 --list 查看名称")
    if len(matches) > 1:
        choices = "、".join(f"{code} {cards[code]['name']}" for code in matches)
        parser.error(f"“{args.name}”匹配多张卡，请指定名称或编号：{choices}")

    card = cards[matches[0]]
    json.dump(card if args.info else card["operation"], sys.stdout, ensure_ascii=False, indent=2)
    print()


if __name__ == "__main__":
    main()
