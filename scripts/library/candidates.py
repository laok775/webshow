"""Extract addresses from local discovery snapshots. Does not run JS or fetch remote URLs."""

import argparse
import csv
import json
import random
import re
from pathlib import Path
from urllib.parse import urlsplit

from check import clean, denied, key
from export_sites import load_public
from lxml import html
from select_sites import blocked


def wander(text):
    # Parse a plain array of string literals. Never evaluate third-party configurations.
    text = re.sub(r"(?m)^\s*//.*", "", text)
    for label in ("pages", "consoles"):
        match = re.search(r"""\b""" + label + r"""\b["']?\s*:\s*\[([^]]+)\]""", text)
        if match:
            for url in re.findall(r"""['"](https://[^'"\s]+)['"]""", match[1]):
                yield label, url


def snapshot(folder):
    for file in sorted(folder.glob("topic-*")):
        slug = file.name[6:].split("-page-")[0]
        if not re.fullmatch("[a-z-]+", slug):
            continue
        for href in html.parse(str(file)).xpath(
            '//a[contains(@href,"utm_source=w3cay")]/@href'
        ):
            yield href, "W", slug
    directory = folder / "wander"
    if directory.exists():
        for path in sorted(directory.glob("*.js")):
            console = clean(path.with_suffix(".url").read_text(encoding="utf8").strip())
            if console:
                for kind, href in wander(path.read_text(encoding="utf8")):
                    if kind == "pages":
                        yield href, "R", console
    path = folder / "blogs-original.csv"
    if path.exists():
        with path.open(encoding="utf-8-sig", newline="") as f:
            for row in csv.reader(f):
                if len(row) > 1:
                    yield row[1].strip().replace("http://", "https://"), "C", ""
    for file in sorted(folder.glob("show-*.json"), reverse=True):
        for item in json.loads(file.read_text(encoding="utf8"))["hits"]:
            if (
                item.get("url")
                and item.get("points", 0) >= 45
                and "show_hn" in item.get("_tags", [])
            ):
                yield item["url"], "H", str(item["objectID"])
    path = folder / "club.html"
    if path.exists():
        for href in html.parse(str(path)).xpath('//a[@class="site"]/@href'):
            yield href, "L", ""
    for file in sorted((folder / "awesome").glob("*/*.md")):
        slug = file.parent.name + "/" + file.stem
        for href in re.findall(
            r"\]\((https://[^\s)]+)", file.read_text(encoding="utf8")
        ):
            yield href, "A", slug
    for file in sorted((folder / "developer").glob("README*.md")):
        for line in file.read_text(encoding="utf8").splitlines():
            match = re.search(
                r":white_check_mark:\s*\[[^]]+\]\((https://[^)\s]+)\)", line
            )
            if match and not re.search(
                r"移植|影视|破解版|翻墙|去水印|视频下载|付费|[0-9]\s*元|代购|私服|博彩|资源下载",
                line,
            ):
                yield match[1], "D", file.name
    path = folder / "list.json"
    if path.exists():
        for entry in json.loads(path.read_text(encoding="utf8"))["data"]:
            if entry["status"] == "RUN":
                yield entry["url"], "T", str(entry["id"])
    path = folder / "smallweb.txt"
    if path.exists():
        feeds = path.read_text(encoding="utf8").splitlines()
        random.Random(407).shuffle(feeds)
        for feed in feeds:
            try:
                a = urlsplit(feed)
            except ValueError:
                continue
            if a.scheme != "https" or not a.hostname or a.netloc != a.hostname:
                continue
            path = re.match(
                "^/(blogs?|posts?|journal|writing|notes|articles|essays|en|weblog)/",
                a.path,
                re.IGNORECASE,
            )
            yield "https://" + a.hostname + (path[0] if path else "/"), "K", ""


def distinct(entries, seen=()):
    seen = set(seen)
    for raw, source, ref in entries:
        url = clean(raw)
        if not url:
            continue
        domain = key(url)
        host = urlsplit(url).hostname
        if (
            domain in seen
            or blocked(domain)
            or domain in denied
            or any(host.endswith("." + s) for s in denied)
        ):
            continue
        if re.search(
            r"casino|porn|betting|xxx|nsfw|[.]adult\b|erotic|escort|gambling|sexcam|[.]sex\b|[-.]18plus|crypto[-.]|darkweb|onlyfans|[.]onion",
            url,
            re.IGNORECASE,
        ):
            continue
        seen.add(domain)
        yield [url, source, ref]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshots", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    existing = [key(item[0]) for item in load_public()]
    data = list(distinct(snapshot(args.snapshots), existing))
    with args.out.open("x", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False)
    print(len(data), "new candidates")
