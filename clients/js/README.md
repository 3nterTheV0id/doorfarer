# doorfarer (JavaScript / TypeScript)

The **official JavaScript/TypeScript client for [Doorfarer](https://doorfarer.com)**: door-to-door trip search.
Doorfarer compares every airport within reach of a home town, adds the train, bus or drive to each, and ranks the
trips by real door-to-door price and time.

- No API key, no signup. The service is free.
- Zero runtime dependencies: uses the global `fetch` (Node 18+, Deno, Bun). Types included.
- Wraps the hosted MCP server at `https://doorfarer.com/mcp`. Full docs: https://doorfarer.com/docs/mcp

There is no separate REST API: this package speaks the same JSON-RPC (MCP) protocol that AI assistants use, so you
get exactly the same answers.

## Install

```bash
npm install doorfarer
```

## Quick start

```js
// ES modules (save as trips.mjs, run: node trips.mjs)
import { Client, TripNotFoundError } from "doorfarer";

const client = new Client();

// Round trip from a home TOWN (not an airport), leaving in March 2027, 5-9 nights, 2 travellers
const trips = await client.findTrips({
  home: "New Haven, CT",
  destinations: ["LON"],
  departFrom: "2027-03-01",
  departTo: "2027-03-31",
  nightsMin: 5,
  nightsMax: 9,
  travellers: 2,
});
console.log(trips.text); // the readable answer, with the top pick
for (const row of trips.rows) {
  console.log(row.id, row.picks, row.origin, "->", row.destination, row.door_to_door_pp);
}

// Step-by-step itinerary for one row: local times, booking link, calendar file
const details = await client.tripDetails(trips.rows[0].id);
console.log(details.text);
console.log("ics:", details.ics_url);
```

Every method returns the tool's structured answer as a plain object, with the readable answer on `.text`
(non-enumerable, so `JSON.stringify` gives just the data). Trip ids last 72 hours: an unknown or expired id throws
`TripNotFoundError`, so call `findTrips` again.

## More examples

```js
// Cheapest one-way in April
await client.findTrips({ home: "Philadelphia, PA", destinations: "DUB", departFrom: "2027-04-01", departTo: "2027-04-30", oneWay: true, priority: "budget" });

// Any time suits: searches the next 3 months
await client.findTrips({ home: "Leeds", destinations: "DUB", dates: "flexible" });

// Cheapest month per airport in reach
await client.priceCalendar({ home: "Leeds", destinations: ["DUB"], monthFrom: "2027-01", monthTo: "2027-06" });

// A group from different towns meeting in one place
await client.findGroupTrips({ homes: ["New Haven, CT", { town: "Ithaca, NY", travellers: 2 }], destinations: ["LIS"], departFrom: "2027-05-01", departTo: "2027-05-31" });

// Report a wrong or confusing answer to the maintainers
await client.sendFeedback({ kind: "bug", whatHappened: "find_trips LBA->DUB showed a 20 h airport wait", searchId: trips.search_id });
```

Options mirror the tool schema in camelCase: `home`, `destinations` (airport, city or country codes, a region, a
continent, `"anywhere"`), `departFrom`/`departTo` (`YYYY-MM-DD`), `dates` (`"from_user"` is set for you when you
pass a date; `"flexible"` for any time), `nightsMin`/`nightsMax`, `travellers`, `priority`
(`budget`/`time`/`balanced`), `oneWay`, `mode` (`public`/`train`/`bus`/`car`/`any`), `currency`, `fromAirports`,
`maxGroundHours`, `limit`. snake_case aliases (`client.find_trips(...)`, `client.trip_details(id)`) work too.
`client.listTools()` returns the live schemas and `client.callTool(name, args)` calls any tool directly.

## Errors

All errors extend `DoorfarerError`:

| Error | When |
|---|---|
| `TripNotFoundError` | `tripDetails` got an unknown or expired id: search again. |
| `ToolError` | A tool reported a problem; the message is the server's explanation. |
| `HTTPError` | HTTP error status (`.status`, `.body`) or the server could not be reached. |
| `ProtocolError` | A JSON-RPC error or an unreadable reply. |
| `TypeError` | Bad arguments caught before calling, e.g. `findTrips` without dates. |

## Command line

```bash
npx doorfarer find --from "Leeds" --to DUB --date 2027-02-26 --until 2027-02-28 --nights 2-4
npx doorfarer details t_3gpfw64x
npx doorfarer calendar --from "Leeds" --to DUB
npx doorfarer --json find --from "New Haven, CT" --to LON --date 2027-03-01 --until 2027-03-31
npx doorfarer tools
```

## Prices and links

Prices come from recent airline-fare searches and can change; each booking link opens a live search with the final
price. **Booking links are affiliate links**: Doorfarer may earn a commission if you book, at no extra cost to you.
Results are ranked by price and travel time, never by commission. https://doorfarer.com/affiliate-disclosure

## Development

```bash
npm install
npm test          # builds, then offline tests against a local fake server
npm run test:live # live smoke test against doorfarer.com
npm pack          # builds dist/ and the tarball
```

## License

MIT for this client library (see `LICENSE`). The Doorfarer name and logo are not covered, and the Doorfarer
service itself is not open source. Source: https://github.com/3nterTheV0id/doorfarer
