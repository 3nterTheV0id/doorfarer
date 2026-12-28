# doorfarer (Python)

The **official Python client for [Doorfarer](https://doorfarer.com)**: door-to-door trip search. Doorfarer compares
every airport within reach of a home town, adds the train, bus or drive to each, and ranks the trips by real
door-to-door price and time.

- No API key, no signup. The service is free.
- Standard library only (`urllib`), Python 3.8+.
- Wraps the hosted MCP server at `https://doorfarer.com/mcp`. Full docs: https://doorfarer.com/docs/mcp

There is no separate REST API: this package speaks the same JSON-RPC (MCP) protocol that AI assistants use, so you
get exactly the same answers.

## Install

```bash
pip install doorfarer
```

## Quick start

```python
from doorfarer import Client, TripNotFoundError

client = Client()

# Round trip from a home TOWN (not an airport), leaving in March 2027, 5-9 nights, 2 travellers
trips = client.find_trips(
    "New Haven, CT",
    ["LON"],
    depart_from="2027-03-01",
    depart_to="2027-03-31",
    nights_min=5,
    nights_max=9,
    travellers=2,
)
print(trips.text)                      # the readable answer, with the top pick
for row in trips["rows"]:              # structured data: a normal dict
    print(row["id"], row["picks"], row["origin"], "->", row["destination"], row["door_to_door_pp"])

# Step-by-step itinerary for one row: local times, booking link, calendar file
details = client.trip_details(trips["rows"][0]["id"])
print(details.text)
print("ics:", details["ics_url"])
```

Trip ids last 72 hours. An unknown or expired id raises `TripNotFoundError`: call `find_trips` again.

## More examples

```python
# Cheapest one-way in April
client.find_trips("Philadelphia, PA", "DUB", depart_from="2027-04-01", depart_to="2027-04-30",
                  one_way=True, priority="budget")

# Any time suits: searches the next 3 months
client.find_trips("Leeds", "DUB", dates="flexible")

# Cheapest month per airport in reach
client.price_calendar("Leeds", ["DUB"], month_from="2027-01", month_to="2027-06")

# A group from different towns meeting in one place
client.find_group_trips(["New Haven, CT", {"town": "Ithaca, NY", "travellers": 2}], ["LIS"],
                        depart_from="2027-05-01", depart_to="2027-05-31")

# Report a wrong or confusing answer to the maintainers
client.send_feedback("bug", "find_trips LBA->DUB showed a 20 h airport wait", search_id=trips["search_id"])
```

`find_trips` arguments mirror the tool's schema: `home`, `destinations` (airport, city or country codes, a region,
a continent, `"anywhere"`), `depart_from`/`depart_to` (`YYYY-MM-DD`), `dates` (`"from_user"` is set for you when
you pass a date; `"flexible"` for any time), `nights_min`/`nights_max`, `travellers`, `priority`
(`budget`/`time`/`balanced`), `one_way`, `mode` (`public`/`train`/`bus`/`car`/`any`), `currency`,
`from_airports`, `max_ground_hours`, `limit`. `client.list_tools()` returns the live schemas, and
`client.call_tool(name, arguments)` calls any tool directly.

## Errors

All errors subclass `doorfarer.DoorfarerError`:

| Error | When |
|---|---|
| `TripNotFoundError` | `trip_details` got an unknown or expired id: search again. |
| `ToolError` | A tool reported a problem; the message is the server's explanation. |
| `HTTPError` | HTTP error status (`.status`, `.body`) or the server could not be reached. |
| `ProtocolError` | A JSON-RPC error or an unreadable reply. |
| `ValueError` | Bad arguments caught before calling, e.g. `find_trips` without dates. |

## Command line

```bash
doorfarer find --from "Leeds" --to DUB --date 2027-02-26 --until 2027-02-28 --nights 2-4
doorfarer details t_3gpfw64x
doorfarer calendar --from "Leeds" --to DUB
doorfarer --json find --from "New Haven, CT" --to LON --date 2027-03-01 --until 2027-03-31
doorfarer tools
```

`python -m doorfarer ...` works too.

## Prices and links

Prices come from recent airline-fare searches and can change; each booking link opens a live search with the final
price. **Booking links are affiliate links**: Doorfarer may earn a commission if you book, at no extra cost to you.
Results are ranked by price and travel time, never by commission. https://doorfarer.com/affiliate-disclosure

## Tests

```bash
python -m unittest discover -s tests                 # offline, against a local fake server
DOORFARER_LIVE=1 python -m unittest tests.test_live  # live smoke test against doorfarer.com
```

## License

MIT for this client library (see `LICENSE`). The Doorfarer name and logo are not covered, and the Doorfarer
service itself is not open source. Source: https://github.com/3nterTheV0id/doorfarer
