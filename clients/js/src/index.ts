/**
 * Official JavaScript/TypeScript client for Doorfarer (https://doorfarer.com).
 *
 * Doorfarer is a hosted MCP server (no API key, no signup). This package wraps its five tools as
 * plain async methods using the global fetch (Node 18+, Deno, Bun, browsers). Docs: https://doorfarer.com/docs/mcp
 */

export const DEFAULT_URL = "https://doorfarer.com/mcp";
export const PROTOCOL_VERSION = "2025-06-18";
export const VERSION = "0.1.0";

/** Base class for every error this client throws. */
export class DoorfarerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The server answered with an HTTP error status, or could not be reached. */
export class HTTPError extends DoorfarerError {
  constructor(message: string, readonly status?: number, readonly body = "") {
    super(message);
  }
}

/** The server sent a JSON-RPC error or a reply this client could not read. */
export class ProtocolError extends DoorfarerError {
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(message);
  }
}

/** A tool ran but reported a problem (MCP isError: true). The message is the server's own explanation. */
export class ToolError extends DoorfarerError {
  constructor(readonly tool: string, message: string) {
    super(message);
  }
}

/** trip_details got an unknown or expired trip id. Trip ids last 72 hours: call findTrips again. */
export class TripNotFoundError extends ToolError {}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A tool's structured answer, plus `text` (non-enumerable): the readable answer the server wrote. */
export type Result<T extends object = Record<string, any>> = T & { readonly text: string; readonly raw: Record<string, any> };

export interface TripRow {
  id: string;
  picks: string[];
  origin: string;
  origin_city?: string;
  destination: string;
  destination_city?: string;
  depart_date: string;
  return_date?: string | null;
  nights?: number | null;
  airline?: string;
  airline_name?: string;
  stops?: number;
  flight_pp?: number;
  ground_pp?: number;
  transfer_pp?: number;
  door_to_door_pp: number;
  door_to_door_total?: number;
  hours_out?: number;
  hours_back?: number | null;
  link?: string;
  [key: string]: any;
}

export interface FindTripsResult {
  status: string;
  rows: TripRow[];
  rows_total?: number;
  headline?: string;
  verdict?: string;
  search_id?: string;
  currency?: string;
  [key: string]: any;
}

export interface TripStep {
  kind: string;
  what: string;
  start: string;
  end: string | null;
  hours?: number;
  start_tz?: string;
  end_tz?: string;
  [key: string]: any;
}

export interface TripDetailsResult {
  trip_id: string;
  origin: string;
  destination: string;
  depart_date: string;
  return_date?: string | null;
  currency: string;
  door_to_door_pp: number;
  door_to_door_total?: number;
  out: TripStep[];
  back?: TripStep[] | null;
  link?: string;
  ics_url: string;
  [key: string]: any;
}

export type Priority = "budget" | "time" | "balanced";
export type Mode = "public" | "train" | "bus" | "car" | "any";

export interface FindTripsOptions {
  /** A town or village, not an airport, e.g. "Leeds" or "Hamden, US". */
  home: string;
  /** Airport codes (DUB), city codes (LON), country codes (PT), a region, a continent, "anywhere" or "abroad". */
  destinations: string | string[];
  /** The window to leave in, "YYYY-MM-DD". */
  departFrom?: string;
  departTo?: string;
  /** "from_user" is set for you when a date is given; "flexible" searches the next 3 months. */
  dates?: "from_user" | "flexible";
  nightsMin?: number;
  nightsMax?: number;
  travellers?: number;
  priority?: Priority;
  oneWay?: boolean;
  anywhere?: boolean;
  mode?: Mode;
  currency?: string;
  fromAirports?: string[];
  maxGroundHours?: number;
  limit?: number;
}

export interface PriceCalendarOptions {
  home: string;
  destinations: string | string[];
  /** "YYYY-MM" */
  monthFrom?: string;
  monthTo?: string;
  oneWay?: boolean;
  currency?: string;
}

export interface FindGroupTripsOptions {
  /** At least two towns, as strings or { town, travellers }. */
  homes: Array<string | { town: string; travellers?: number }>;
  destinations: string | string[];
  departFrom?: string;
  departTo?: string;
  flexible?: boolean;
  nightsMin?: number;
  nightsMax?: number;
  priority?: Priority;
  sameDay?: boolean;
  oneWay?: boolean;
  anywhere?: boolean;
  mode?: Mode;
  currency?: string;
  maxGroundHours?: number;
}

export interface SendFeedbackOptions {
  kind: "bug" | "confusing" | "idea";
  whatHappened: string;
  suggestion?: string;
  searchId?: string;
}

export interface ClientOptions {
  /** The MCP endpoint. Default https://doorfarer.com/mcp. */
  url?: string;
  /** Milliseconds to wait per request. Searches usually take 5-30 s. Default 120000. */
  timeoutMs?: number;
  /** Sent as User-Agent where the runtime allows it. */
  userAgent?: string;
  /** A fetch implementation. Default: globalThis.fetch. */
  fetch?: typeof fetch;
}

const TRIP_GONE = /trip with this id|expired|no longer|not found|unknown trip/i;

function asList(value: string | string[]): string[] {
  return typeof value === "string" ? [value] : [...value];
}

function dropUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) out[k] = v;
  return out;
}

function parseBody(text: string, contentType: string): any {
  if (!text.trim()) return null;
  let payload = text;
  if (contentType.includes("text/event-stream")) {
    let last: string | null = null;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        const chunk = line.slice(5).trim();
        if (chunk) last = chunk;
      }
    }
    if (last === null) throw new ProtocolError("Empty event stream from the server.");
    payload = last;
  }
  try {
    return JSON.parse(payload);
  } catch {
    throw new ProtocolError(`The server did not return JSON: ${payload.slice(0, 200)}`);
  }
}

/**
 * Client for the Doorfarer MCP server. No API key needed. Reuse one instance; it runs the MCP
 * initialize handshake once, on the first call.
 *
 * @example
 * const client = new Client();
 * const trips = await client.findTrips({ home: "Leeds", destinations: ["DUB"], departFrom: "2027-02-26", departTo: "2027-02-28" });
 * console.log(trips.text);
 * const details = await client.tripDetails(trips.rows[0].id);
 */
export class Client {
  readonly url: string;
  readonly timeoutMs: number;
  readonly userAgent: string;
  serverInfo: Record<string, any> | null = null;
  instructions: string | null = null;
  private readonly fetchImpl: typeof fetch;
  private sessionId: string | null = null;
  private nextId = 1;
  private initPromise: Promise<Record<string, any>> | null = null;

  constructor(options: ClientOptions = {}) {
    this.url = options.url ?? DEFAULT_URL;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.userAgent = options.userAgent ?? `doorfarer-js/${VERSION}`;
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== "function") {
      throw new DoorfarerError("No global fetch found: use Node 18+ or pass { fetch } to new Client().");
    }
    this.fetchImpl = f.bind(globalThis);
  }

  private async post(message: Record<string, unknown>): Promise<any> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": this.userAgent,
      "MCP-Protocol-Version": PROTOCOL_VERSION,
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new HTTPError(`Could not reach Doorfarer at ${this.url}: ${reason}`);
    }
    const sid = response.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.error === "object" && parsed.error?.message) detail = parsed.error.message;
      } catch {
        /* not JSON */
      }
      throw new HTTPError(`Doorfarer returned HTTP ${response.status}: ${detail.trim().slice(0, 300)}`, response.status, text.slice(0, 1000));
    }
    return parseBody(text, response.headers.get("content-type") ?? "");
  }

  private async request(method: string, params?: Record<string, unknown>): Promise<any> {
    const message: Record<string, unknown> = { jsonrpc: "2.0", id: this.nextId++, method };
    if (params !== undefined) message.params = params;
    const reply = await this.post(message);
    if (!reply || typeof reply !== "object") throw new ProtocolError(`Unexpected reply to ${method}`);
    if ("error" in reply) {
      const err = reply.error ?? {};
      throw new ProtocolError(`${method} failed: ${err.message ?? JSON.stringify(err)}`, err.code, err.data);
    }
    return reply.result;
  }

  /** Run the MCP handshake. Called automatically before the first tool call. */
  initialize(): Promise<Record<string, any>> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const result = (await this.request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "doorfarer-js", version: VERSION },
        })) ?? {};
        this.serverInfo = result.serverInfo ?? null;
        this.instructions = result.instructions ?? null;
        await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
        return result;
      })().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  /** The server's tools with their live input schemas. */
  async listTools(): Promise<Array<{ name: string; description?: string; inputSchema?: Record<string, any> }>> {
    await this.initialize();
    const result = (await this.request("tools/list")) ?? {};
    return result.tools ?? [];
  }

  /** Call any Doorfarer tool by name. Throws ToolError when the tool reports a problem. */
  async callTool<T extends object = Record<string, any>>(name: string, args: Record<string, unknown> = {}): Promise<Result<T>> {
    await this.initialize();
    const result = (await this.request("tools/call", { name, arguments: args })) ?? {};
    const content: Array<{ type: string; text?: string }> = result.content ?? [];
    const text = content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n\n");
    if (result.isError) {
      let message = text || `Doorfarer reported an error from ${name}.`;
      if (name === "trip_details" && TRIP_GONE.test(message)) {
        if (!message.includes("find_trips")) message += " Trip ids last 72 hours: call find_trips again.";
        throw new TripNotFoundError(name, message);
      }
      throw new ToolError(name, message);
    }
    let structured = result.structuredContent;
    if (structured == null && text) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) structured = parsed;
      } catch {
        /* text only */
      }
    }
    const out = { ...(structured ?? {}) };
    Object.defineProperty(out, "text", { value: text, enumerable: false });
    Object.defineProperty(out, "raw", { value: result, enumerable: false });
    return out as Result<T>;
  }

  /** Round or one-way trips from a home town, door to door, across every airport in reach. */
  findTrips(options: FindTripsOptions): Promise<Result<FindTripsResult>> {
    let dates = options.dates;
    if (!dates) {
      if (options.departFrom || options.departTo) dates = "from_user";
      else
        return Promise.reject(
          new TypeError(
            "findTrips needs travel dates: pass departFrom/departTo ('YYYY-MM-DD'), or dates: 'flexible' if any time suits (the next 3 months are searched).",
          ),
        );
    }
    return this.callTool<FindTripsResult>(
      "find_trips",
      dropUndefined({
        home: options.home,
        destinations: asList(options.destinations),
        dates,
        depart_from: options.departFrom,
        depart_to: options.departTo,
        nights_min: options.nightsMin,
        nights_max: options.nightsMax,
        travellers: options.travellers,
        priority: options.priority,
        one_way: options.oneWay,
        anywhere: options.anywhere,
        mode: options.mode,
        currency: options.currency,
        from_airports: options.fromAirports,
        max_ground_hours: options.maxGroundHours,
        limit: options.limit,
      }),
    );
  }

  /** One trip from a findTrips answer, step by step. Throws TripNotFoundError for unknown/expired ids (72 h). */
  tripDetails(tripId: string): Promise<Result<TripDetailsResult>> {
    return this.callTool<TripDetailsResult>("trip_details", { trip_id: tripId });
  }

  /** The cheapest month to go, per airport in reach. */
  priceCalendar(options: PriceCalendarOptions): Promise<Result> {
    return this.callTool(
      "price_calendar",
      dropUndefined({
        home: options.home,
        destinations: asList(options.destinations),
        month_from: options.monthFrom,
        month_to: options.monthTo,
        one_way: options.oneWay,
        currency: options.currency,
      }),
    );
  }

  /** Trips for a group leaving from different towns to meet in one place on the same dates. */
  findGroupTrips(options: FindGroupTripsOptions): Promise<Result> {
    const homes = options.homes.map((h) => (typeof h === "string" ? { town: h } : { ...h }));
    if (homes.length < 2) {
      return Promise.reject(new TypeError("findGroupTrips needs at least two home towns; use findTrips for one."));
    }
    return this.callTool(
      "find_group_trips",
      dropUndefined({
        homes,
        destinations: asList(options.destinations),
        depart_from: options.departFrom,
        depart_to: options.departTo,
        flexible: options.flexible,
        nights_min: options.nightsMin,
        nights_max: options.nightsMax,
        priority: options.priority,
        same_day: options.sameDay,
        one_way: options.oneWay,
        anywhere: options.anywhere,
        mode: options.mode,
        currency: options.currency,
        max_ground_hours: options.maxGroundHours,
      }),
    );
  }

  /** Tell Doorfarer's maker where an answer fell short. */
  sendFeedback(options: SendFeedbackOptions): Promise<Result> {
    return this.callTool(
      "send_feedback",
      dropUndefined({
        kind: options.kind,
        what_happened: options.whatHappened,
        suggestion: options.suggestion,
        search_id: options.searchId,
      }),
    );
  }

  // snake_case aliases, so code written from the tool names works too
  find_trips(options: FindTripsOptions) { return this.findTrips(options); }
  trip_details(tripId: string) { return this.tripDetails(tripId); }
  price_calendar(options: PriceCalendarOptions) { return this.priceCalendar(options); }
  find_group_trips(options: FindGroupTripsOptions) { return this.findGroupTrips(options); }
  send_feedback(options: SendFeedbackOptions) { return this.sendFeedback(options); }
}

export default Client;
