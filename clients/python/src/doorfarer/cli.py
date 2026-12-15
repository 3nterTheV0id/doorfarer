"""Command line: `doorfarer find --from Leeds --to DUB --date 2027-02-26`."""
from __future__ import annotations

import argparse
import json
import sys
from typing import List, Optional

from . import __version__
from .client import DEFAULT_URL, Client, DoorfarerError


def _nights(value: str):
    if "-" in value:
        low, high = value.split("-", 1)
        return int(low), int(high)
    n = int(value)
    return n, n


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="doorfarer",
        description="Door-to-door trip search from the command line (official Doorfarer client). "
                    "Docs: https://doorfarer.com/docs/mcp",
    )
    p.add_argument("--version", action="version", version="doorfarer " + __version__)
    p.add_argument("--url", default=DEFAULT_URL, help=argparse.SUPPRESS)
    p.add_argument("--json", action="store_true", help="print the structured answer as JSON")
    sub = p.add_subparsers(dest="command")

    f = sub.add_parser("find", help="find trips from a home town (find_trips)")
    f.add_argument("--from", dest="home", required=True, help='home town, e.g. "Leeds" (not an airport)')
    f.add_argument("--to", dest="to", required=True, action="append",
                   help="destination: airport/city/country code, region or 'anywhere' (repeatable)")
    f.add_argument("--date", help="earliest departure, YYYY-MM-DD")
    f.add_argument("--until", help="latest departure, YYYY-MM-DD (default: same as --date)")
    f.add_argument("--flexible", action="store_true", help="any time suits: search the next 3 months")
    f.add_argument("--nights", type=_nights, help="trip length, e.g. 7 or 5-9")
    f.add_argument("--travellers", type=int)
    f.add_argument("--priority", choices=["budget", "time", "balanced"])
    f.add_argument("--one-way", action="store_true")
    f.add_argument("--mode", choices=["public", "train", "bus", "car", "any"])
    f.add_argument("--currency")
    f.add_argument("--limit", type=int)

    d = sub.add_parser("details", help="one trip step by step (trip_details)")
    d.add_argument("trip_id", help='a row id from "find", e.g. t_3gpfw64x')

    c = sub.add_parser("calendar", help="cheapest month per airport (price_calendar)")
    c.add_argument("--from", dest="home", required=True)
    c.add_argument("--to", dest="to", required=True, action="append")
    c.add_argument("--month-from")
    c.add_argument("--month-to")
    c.add_argument("--one-way", action="store_true")
    c.add_argument("--currency")

    sub.add_parser("tools", help="list the server's tools")
    return p


def main(argv: Optional[List[str]] = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    if not args.command:
        parser.print_help()
        return 2
    client = Client(url=args.url)
    try:
        if args.command == "tools":
            tools = client.list_tools()
            if args.json:
                print(json.dumps(tools, indent=2, ensure_ascii=False))
            else:
                for tool in tools:
                    print("%s: %s" % (tool["name"], (tool.get("description") or "").split(". ")[0]))
            return 0
        if args.command == "find":
            if not args.date and not args.flexible:
                parser.error("find needs --date YYYY-MM-DD (optionally --until), or --flexible")
            nights = args.nights or (None, None)
            result = client.find_trips(
                args.home, args.to,
                depart_from=args.date, depart_to=args.until or args.date,
                dates="flexible" if args.flexible and not args.date else None,
                nights_min=nights[0], nights_max=nights[1],
                travellers=args.travellers, priority=args.priority,
                one_way=True if args.one_way else None, mode=args.mode,
                currency=args.currency, limit=args.limit,
            )
        elif args.command == "details":
            result = client.trip_details(args.trip_id)
        else:
            result = client.price_calendar(
                args.home, args.to, month_from=args.month_from, month_to=args.month_to,
                one_way=True if args.one_way else None, currency=args.currency,
            )
    except DoorfarerError as exc:
        print("doorfarer: %s" % exc, file=sys.stderr)
        return 1
    print(json.dumps(dict(result), indent=2, ensure_ascii=False) if args.json else result.text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
