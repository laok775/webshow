"""Refresh published sites or check incoming candidates. Writes private JSONL, never publishes."""

import argparse
import asyncio
import json
from collections import Counter
from pathlib import Path

from candidates import distinct
from check import inspect, key, session
from export_sites import load_public


async def run(entries, out, workers, limit):
    done = set()
    if out.exists():
        with out.open(encoding="utf8") as f:
            for line in f:
                if not line.endswith("\n"):
                    raise ValueError("Partial last line, repair it before resuming")
                done.add(json.loads(line)[0])
    pending = [entry for entry in distinct(entries, done)]
    queue = iter(pending[:limit])
    counts = Counter()
    print("Remaining:", len(pending), "Checking:", min(limit, len(pending)))
    async with session(workers) as client:
        with out.open("a", encoding="utf8") as f:

            async def worker():
                for url, src, ref in queue:
                    result = await inspect(client, url)
                    counts[result.get("error", "html")] += 1
                    row = [key(url), url, src, ref, result]
                    f.write(json.dumps(row, ensure_ascii=False) + "\n")
                    f.flush()
                    if counts.total() % 100 == 0:
                        print(counts.total(), counts.most_common(4), flush=True)

            await asyncio.gather(*(worker() for _ in range(workers)))
    print(counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument(
        "--new",
        type=Path,
        help="Add candidate triples [URL, source, reference] after existing entries",
    )
    parser.add_argument("--workers", type=int, default=8, choices=range(1, 33))
    parser.add_argument(
        "--limit", type=int, default=100, help="Maximum new sites per invocation"
    )
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("limit must be positive")
    entries = [[item[0], item[4], item[5]] for item in load_public()]
    if args.new:
        entries.extend(json.loads(args.new.read_text(encoding="utf8")))
    asyncio.run(run(entries, args.out, args.workers, args.limit))
