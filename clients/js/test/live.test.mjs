// Live smoke test against https://doorfarer.com/mcp. Opt in: DOORFARER_LIVE=1 node --test test/live.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, TripNotFoundError } from "../dist/index.js";

const live = process.env.DOORFARER_LIVE === "1";
const iso = (d) => d.toISOString().slice(0, 10);

test("live: findTrips -> tripDetails", { skip: !live && "set DOORFARER_LIVE=1" }, async () => {
  const client = new Client();
  const start = new Date(Date.now() + 60 * 864e5);
  const found = await client.findTrips({
    home: "Leeds", destinations: ["DUB"], departFrom: iso(start), departTo: iso(new Date(start.getTime() + 6 * 864e5)), nightsMin: 2, nightsMax: 4,
  });
  assert.ok(found.rows.length > 0, found.text);
  const tripId = found.rows[0].id;
  const details = await client.tripDetails(tripId);
  assert.equal(details.trip_id, tripId);
  assert.match(details.ics_url, /^https:\/\//);
  assert.match(details.text, /Leave home/);
});

test("live: unknown trip id", { skip: !live && "set DOORFARER_LIVE=1" }, async () => {
  await assert.rejects(new Client().tripDetails("t_zzzzzzzz"), TripNotFoundError);
});
