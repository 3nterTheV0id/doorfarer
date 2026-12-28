// Offline tests against a local fake MCP server. Run: npm test
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, HTTPError, ProtocolError, ToolError, TripNotFoundError } from "../dist/index.js";

const run = promisify(execFile);
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const FIND = { status: "ok", rows_total: 1, search_id: "s_test", rows: [{ id: "t_abc12345", origin: "LBA", destination: "DUB" }] };
let calls = [];
let mode = "json";
let server, url;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body);
      calls.push({ msg, headers: req.headers });
      const send = (status, payload, type = "application/json") => {
        res.writeHead(status, { "Content-Type": type });
        res.end(payload == null ? "" : typeof payload === "string" ? payload : JSON.stringify(payload));
      };
      if (mode === "http500") return send(500, { jsonrpc: "2.0", error: { code: -32603, message: "boom" } });
      if (!("id" in msg)) return send(202, null);
      let result;
      if (msg.method === "initialize") result = { serverInfo: { name: "fake" }, instructions: "be nice" };
      else if (msg.method === "tools/list") result = { tools: [{ name: "find_trips", description: "Finds trips. More." }] };
      else if (msg.method === "tools/call") {
        const { name, arguments: args } = msg.params;
        if (name === "find_trips") result = { content: [{ type: "text", text: "Top pick: LBA to DUB" }], structuredContent: FIND };
        else if (name === "trip_details" && args.trip_id === "t_gone")
          result = { content: [{ type: "text", text: "We don't have a trip with this id: it may be mistyped." }], isError: true };
        else if (name === "trip_details")
          result = { content: [{ type: "text", text: "Trip " + args.trip_id }], structuredContent: { trip_id: args.trip_id, ics_url: "https://x/ics" } };
        else if (name === "nojson") result = { content: [{ type: "text", text: JSON.stringify({ a: 1 }) }] };
        else result = { content: [{ type: "text", text: "Unknown tool: " + name }], isError: true };
      } else return send(200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
      const reply = { jsonrpc: "2.0", id: msg.id, result };
      if (mode === "sse") return send(200, "event: message\ndata: " + JSON.stringify(reply) + "\n\n", "text/event-stream");
      send(200, reply);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/mcp`;
});
after(() => server.close());
beforeEach(() => { calls = []; mode = "json"; });

const client = () => new Client({ url, timeoutMs: 5000 });

test("handshake once, then tool calls", async () => {
  const c = client();
  await c.findTrips({ home: "Leeds", destinations: "DUB", departFrom: "2027-02-26", departTo: "2027-02-28" });
  await c.tripDetails("t_abc12345");
  assert.deepEqual(calls.map((x) => x.msg.method), ["initialize", "notifications/initialized", "tools/call", "tools/call"]);
  assert.equal(c.serverInfo.name, "fake");
  assert.equal(c.instructions, "be nice");
});

test("concurrent first calls share one handshake", async () => {
  const c = client();
  await Promise.all([c.listTools(), c.listTools()]);
  assert.equal(calls.filter((x) => x.msg.method === "initialize").length, 1);
});

test("headers", async () => {
  await client().listTools();
  const h = calls[0].headers;
  assert.equal(h["content-type"], "application/json");
  assert.match(h.accept, /application\/json/);
  assert.match(h.accept, /text\/event-stream/);
  assert.match(h["user-agent"], /^doorfarer-js\//);
});

test("findTrips maps arguments and returns structured data + text", async () => {
  const r = await client().findTrips({ home: "Leeds", destinations: "DUB", departFrom: "2027-02-26", departTo: "2027-02-28", nightsMin: 2, nightsMax: 3, travellers: 2 });
  assert.deepEqual(calls.at(-1).msg.params.arguments, {
    home: "Leeds", destinations: ["DUB"], dates: "from_user", depart_from: "2027-02-26", depart_to: "2027-02-28", nights_min: 2, nights_max: 3, travellers: 2,
  });
  assert.equal(r.rows[0].id, "t_abc12345");
  assert.equal(r.text, "Top pick: LBA to DUB");
  assert.equal(Object.keys(r).includes("text"), false, "text is non-enumerable");
  assert.equal(JSON.parse(JSON.stringify(r)).search_id, "s_test");
});

test("snake_case aliases work", async () => {
  const r = await client().trip_details("t_abc12345");
  assert.equal(r.trip_id, "t_abc12345");
});

test("findTrips without dates is rejected before any request", async () => {
  await assert.rejects(client().findTrips({ home: "Leeds", destinations: ["DUB"] }), /flexible/);
  assert.equal(calls.length, 0);
});

test("flexible dates", async () => {
  await client().findTrips({ home: "Leeds", destinations: ["DUB"], dates: "flexible" });
  assert.equal(calls.at(-1).msg.params.arguments.dates, "flexible");
});

test("expired trip id -> TripNotFoundError telling you to search again", async () => {
  await assert.rejects(client().tripDetails("t_gone"), (e) => e instanceof TripNotFoundError && e instanceof ToolError && /find_trips again/.test(e.message));
});

test("unknown tool -> ToolError", async () => {
  await assert.rejects(client().callTool("nope"), (e) => e instanceof ToolError && !(e instanceof TripNotFoundError) && /Unknown tool/.test(e.message));
});

test("JSON text fallback", async () => {
  assert.equal((await client().callTool("nojson")).a, 1);
});

test("SSE replies are parsed", async () => {
  mode = "sse";
  const r = await client().findTrips({ home: "Leeds", destinations: "DUB", departFrom: "2027-02-26" });
  assert.equal(r.search_id, "s_test");
});

test("HTTP errors", async () => {
  mode = "http500";
  await assert.rejects(client().listTools(), (e) => e instanceof HTTPError && e.status === 500 && /boom/.test(e.message));
});

test("unreachable server", async () => {
  await assert.rejects(new Client({ url: "http://127.0.0.1:9/mcp", timeoutMs: 2000 }).listTools(), HTTPError);
});

test("group trips need two homes and normalise strings", async () => {
  await assert.rejects(client().findGroupTrips({ homes: ["Leeds"], destinations: "DUB" }), /two home towns/);
  await client().findGroupTrips({ homes: ["Leeds", { town: "York", travellers: 2 }], destinations: "DUB", flexible: true }).catch(() => {});
  assert.deepEqual(calls.at(-1).msg.params.arguments.homes, [{ town: "Leeds" }, { town: "York", travellers: 2 }]);
});

test("ProtocolError is exported", () => assert.equal(typeof ProtocolError, "function"));

test("CLI find + details --json", async () => {
  const { stdout } = await run(process.execPath, [CLI, "--url", url, "find", "--from", "Leeds", "--to", "DUB", "--date", "2027-02-26", "--nights", "2-3"]);
  assert.match(stdout, /Top pick/);
  const a = calls.at(-1).msg.params.arguments;
  assert.deepEqual([a.depart_to, a.nights_min, a.nights_max], ["2027-02-26", 2, 3]);
  const out2 = await run(process.execPath, [CLI, "--url", url, "--json", "details", "t_abc12345"]);
  assert.equal(JSON.parse(out2.stdout).ics_url, "https://x/ics");
});

test("CLI error exit code", async () => {
  await assert.rejects(run(process.execPath, [CLI, "--url", url, "details", "t_gone"]), (e) => e.code === 1 && /find_trips/.test(e.stderr));
});
