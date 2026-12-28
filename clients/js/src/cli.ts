#!/usr/bin/env node
import { parseArgs } from "node:util";
import { Client, DEFAULT_URL, DoorfarerError, VERSION } from "./index.js";

const HELP = `doorfarer ${VERSION}: door-to-door trip search (official Doorfarer client)
Docs: https://doorfarer.com/docs/mcp

Usage:
  doorfarer find --from <town> --to <dest> [--to <dest>] --date YYYY-MM-DD [--until YYYY-MM-DD]
                 [--nights 7|5-9] [--travellers N] [--priority budget|time|balanced] [--one-way]
                 [--mode public|train|bus|car|any] [--currency EUR] [--limit N] [--flexible]
  doorfarer details <trip_id>
  doorfarer calendar --from <town> --to <dest> [--month-from YYYY-MM] [--month-to YYYY-MM]
  doorfarer tools
Options: --json (structured output), --help, --version`;

async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        from: { type: "string" },
        to: { type: "string", multiple: true },
        date: { type: "string" },
        until: { type: "string" },
        nights: { type: "string" },
        travellers: { type: "string" },
        priority: { type: "string" },
        "one-way": { type: "boolean" },
        mode: { type: "string" },
        currency: { type: "string" },
        limit: { type: "string" },
        flexible: { type: "boolean" },
        "month-from": { type: "string" },
        "month-to": { type: "string" },
        json: { type: "boolean" },
        url: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
    });
  } catch (err) {
    console.error(`doorfarer: ${(err as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.version) { console.log(`doorfarer ${VERSION}`); return 0; }
  const command = positionals[0];
  if (v.help || !command) { console.log(HELP); return command || v.help ? 0 : 2; }
  const client = new Client({ url: v.url ?? DEFAULT_URL });
  const num = (s?: string) => (s === undefined ? undefined : Number(s));
  try {
    let result: any;
    if (command === "tools") {
      const tools = await client.listTools();
      if (v.json) console.log(JSON.stringify(tools, null, 2));
      else for (const t of tools) console.log(`${t.name}: ${(t.description ?? "").split(". ")[0]}`);
      return 0;
    } else if (command === "find") {
      if (!v.from || !v.to) { console.error("doorfarer: find needs --from <town> and --to <destination>"); return 2; }
      if (!v.date && !v.flexible) { console.error("doorfarer: find needs --date YYYY-MM-DD (optionally --until), or --flexible"); return 2; }
      let nightsMin: number | undefined, nightsMax: number | undefined;
      if (v.nights) {
        const [a, b] = v.nights.split("-");
        nightsMin = Number(a); nightsMax = Number(b ?? a);
      }
      result = await client.findTrips({
        home: v.from, destinations: v.to,
        departFrom: v.date, departTo: v.until ?? v.date,
        dates: v.flexible && !v.date ? "flexible" : undefined,
        nightsMin, nightsMax, travellers: num(v.travellers),
        priority: v.priority as any, oneWay: v["one-way"] ? true : undefined,
        mode: v.mode as any, currency: v.currency, limit: num(v.limit),
      });
    } else if (command === "details") {
      if (!positionals[1]) { console.error("doorfarer: details needs a trip id, e.g. t_3gpfw64x"); return 2; }
      result = await client.tripDetails(positionals[1]);
    } else if (command === "calendar") {
      if (!v.from || !v.to) { console.error("doorfarer: calendar needs --from <town> and --to <destination>"); return 2; }
      result = await client.priceCalendar({
        home: v.from, destinations: v.to, monthFrom: v["month-from"], monthTo: v["month-to"],
        oneWay: v["one-way"] ? true : undefined, currency: v.currency,
      });
    } else {
      console.error(`doorfarer: unknown command "${command}"\n\n${HELP}`);
      return 2;
    }
    console.log(v.json ? JSON.stringify(result, null, 2) : result.text);
    return 0;
  } catch (err) {
    if (err instanceof DoorfarerError || err instanceof TypeError) {
      console.error(`doorfarer: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

main().then((code) => { process.exitCode = code; });
