"""Doorfarer client: JSON-RPC over HTTP to https://doorfarer.com/mcp, standard library only."""
from __future__ import annotations

import itertools
import json
import re
import socket
import urllib.error
import urllib.request
from typing import Any, Dict, Iterable, List, Optional, Sequence, Union

DEFAULT_URL = "https://doorfarer.com/mcp"
PROTOCOL_VERSION = "2025-06-18"
_VERSION = "0.1.0"
_USER_AGENT = "doorfarer-python/" + _VERSION

Destinations = Union[str, Sequence[str]]
_TRIP_GONE = re.compile(r"trip with this id|expired|no longer|not found|unknown trip", re.I)


class DoorfarerError(Exception):
    """Base class for every error this client raises."""


class HTTPError(DoorfarerError):
    """The server answered with an HTTP error status, or could not be reached."""

    def __init__(self, message: str, status: Optional[int] = None, body: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.body = body


class ProtocolError(DoorfarerError):
    """The server sent a JSON-RPC error or a reply this client could not read."""

    def __init__(self, message: str, code: Optional[int] = None, data: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.data = data


class ToolError(DoorfarerError):
    """A tool ran but reported a problem (MCP `isError: true`). The message is the server's own explanation."""

    def __init__(self, tool: str, message: str) -> None:
        super().__init__(message)
        self.tool = tool


class TripNotFoundError(ToolError):
    """trip_details got an unknown or expired trip id. Trip ids last 72 hours: call find_trips again."""


class Result(dict):  # type: ignore[type-arg]
    """A tool's structured answer (a normal dict), plus `.text`: the readable answer the server wrote."""

    def __init__(self, structured: Optional[Dict[str, Any]], text: str, raw: Dict[str, Any]) -> None:
        super().__init__(structured or {})
        self.text = text
        self.raw = raw

    def __repr__(self) -> str:
        return "Result(%s)" % dict.__repr__(self)


def _as_list(value: Destinations) -> List[str]:
    if isinstance(value, str):
        return [value]
    return list(value)


def _drop_none(args: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in args.items() if v is not None}


def _parse_body(body: bytes, content_type: str) -> Any:
    text = body.decode("utf-8", errors="replace")
    if not text.strip():
        return None
    if "text/event-stream" in content_type:
        # Streamable HTTP may answer as server-sent events: take the last JSON "data:" payload.
        payload = None
        for line in text.splitlines():
            if line.startswith("data:"):
                chunk = line[5:].strip()
                if chunk:
                    payload = chunk
        if payload is None:
            raise ProtocolError("Empty event stream from the server.")
        text = payload
    try:
        return json.loads(text)
    except ValueError as exc:
        raise ProtocolError("The server did not return JSON: %r" % text[:200]) from exc


class Client:
    """Client for the Doorfarer MCP server.

    No API key is needed. One instance can be reused for many calls; it performs the
    MCP `initialize` handshake once, on the first call.

    Args:
        url: The MCP endpoint. Default https://doorfarer.com/mcp.
        timeout: Seconds to wait per request. Searches usually take 5-30 s. Default 120.
        user_agent: Sent as the User-Agent header.
    """

    def __init__(self, url: str = DEFAULT_URL, timeout: float = 120.0, user_agent: Optional[str] = None) -> None:
        self.url = url
        self.timeout = timeout
        self.user_agent = user_agent or _USER_AGENT
        self.server_info: Optional[Dict[str, Any]] = None
        self.instructions: Optional[str] = None
        self._session_id: Optional[str] = None
        self._ids = itertools.count(1)
        self._initialized = False

    # ---- transport ---------------------------------------------------------------------------------------------

    def _post(self, message: Dict[str, Any]) -> Any:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": self.user_agent,
            "MCP-Protocol-Version": PROTOCOL_VERSION,
        }
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        request = urllib.request.Request(
            self.url, data=json.dumps(message).encode("utf-8"), headers=headers, method="POST"
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                session_id = response.headers.get("Mcp-Session-Id")
                if session_id:
                    self._session_id = session_id
                return _parse_body(response.read(), response.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")[:1000]
            detail = body
            try:
                parsed = json.loads(body)
                if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict):
                    detail = parsed["error"].get("message", body)
            except ValueError:
                pass
            raise HTTPError("Doorfarer returned HTTP %d: %s" % (exc.code, detail.strip()[:300]),
                            status=exc.code, body=body) from exc
        except (urllib.error.URLError, socket.timeout, TimeoutError) as exc:
            reason = getattr(exc, "reason", exc)
            raise HTTPError("Could not reach Doorfarer at %s: %s" % (self.url, reason)) from exc

    def _request(self, method: str, params: Optional[Dict[str, Any]] = None) -> Any:
        message: Dict[str, Any] = {"jsonrpc": "2.0", "id": next(self._ids), "method": method}
        if params is not None:
            message["params"] = params
        reply = self._post(message)
        if not isinstance(reply, dict):
            raise ProtocolError("Unexpected reply to %s: %r" % (method, reply))
        if "error" in reply:
            err = reply["error"] or {}
            raise ProtocolError("%s failed: %s" % (method, err.get("message", err)),
                                code=err.get("code"), data=err.get("data"))
        return reply.get("result")

    def initialize(self) -> Dict[str, Any]:
        """Run the MCP handshake. Called automatically before the first tool call."""
        result = self._request("initialize", {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": "doorfarer-python", "version": _VERSION},
        }) or {}
        self.server_info = result.get("serverInfo")
        self.instructions = result.get("instructions")
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        self._initialized = True
        return result

    def _ensure_initialized(self) -> None:
        if not self._initialized:
            self.initialize()

    # ---- generic -----------------------------------------------------------------------------------------------

    def list_tools(self) -> List[Dict[str, Any]]:
        """The server's tools with their live input schemas."""
        self._ensure_initialized()
        result = self._request("tools/list") or {}
        return list(result.get("tools", []))

    def call_tool(self, name: str, arguments: Optional[Dict[str, Any]] = None) -> Result:
        """Call any Doorfarer tool by name. Raises ToolError when the tool reports a problem."""
        self._ensure_initialized()
        result = self._request("tools/call", {"name": name, "arguments": arguments or {}}) or {}
        content = result.get("content") or []
        text = "\n\n".join(part.get("text", "") for part in content if part.get("type") == "text")
        if result.get("isError"):
            message = text or "Doorfarer reported an error from %s." % name
            if name == "trip_details" and _TRIP_GONE.search(message):
                if "find_trips" not in message:
                    message += " Trip ids last 72 hours: call find_trips again."
                raise TripNotFoundError(name, message)
            raise ToolError(name, message)
        structured = result.get("structuredContent")
        if structured is None and text:
            try:
                parsed = json.loads(text)
                structured = parsed if isinstance(parsed, dict) else None
            except ValueError:
                structured = None
        return Result(structured, text, result)

    # ---- typed tools -------------------------------------------------------------------------------------------

    def find_trips(
        self,
        home: str,
        destinations: Destinations,
        *,
        depart_from: Optional[str] = None,
        depart_to: Optional[str] = None,
        dates: Optional[str] = None,
        nights_min: Optional[int] = None,
        nights_max: Optional[int] = None,
        travellers: Optional[int] = None,
        priority: Optional[str] = None,
        one_way: Optional[bool] = None,
        anywhere: Optional[bool] = None,
        mode: Optional[str] = None,
        currency: Optional[str] = None,
        from_airports: Optional[Iterable[str]] = None,
        max_ground_hours: Optional[float] = None,
        limit: Optional[int] = None,
    ) -> Result:
        """Find round or one-way trips from a home town, door to door, across every airport in reach.

        Args:
            home: A town or village, not an airport, e.g. "Leeds" or "Hamden, US".
            destinations: Airport codes (DUB), city codes (LON), country codes (PT), a region,
                a continent, "anywhere" or "abroad". A string or a list of up to 6.
            depart_from, depart_to: The window to leave in, "YYYY-MM-DD".
            dates: "from_user" (default when a date is given) or "flexible" (any time: the next
                3 months are searched). Required when no date is given.
            nights_min, nights_max: Trip length in nights (server default 2-14).
            travellers: Adults travelling together (1-9).
            priority: "budget", "time" or "balanced" (default).
            one_way: True for one way only.
            mode: How the traveller gets to the airport: "public", "train", "bus", "car" or "any".
            currency: ISO code to show prices in.

        Returns:
            Result: a dict with "rows" (each with an "id" for trip_details), "headline",
            "search_id" and more; `.text` holds the readable answer.
        """
        if dates is None:
            if depart_from or depart_to:
                dates = "from_user"
            else:
                raise ValueError(
                    "find_trips needs travel dates: pass depart_from/depart_to ('YYYY-MM-DD'), "
                    "or dates='flexible' if any time suits (the next 3 months are searched)."
                )
        args = _drop_none({
            "home": home,
            "destinations": _as_list(destinations),
            "dates": dates,
            "depart_from": depart_from,
            "depart_to": depart_to,
            "nights_min": nights_min,
            "nights_max": nights_max,
            "travellers": travellers,
            "priority": priority,
            "one_way": one_way,
            "anywhere": anywhere,
            "mode": mode,
            "currency": currency,
            "from_airports": list(from_airports) if from_airports is not None else None,
            "max_ground_hours": max_ground_hours,
            "limit": limit,
        })
        return self.call_tool("find_trips", args)

    def trip_details(self, trip_id: str) -> Result:
        """One trip from a find_trips answer, step by step with local times, booking link and .ics URL.

        Raises TripNotFoundError when the id is unknown or older than 72 hours: search again.
        """
        return self.call_tool("trip_details", {"trip_id": trip_id})

    def price_calendar(
        self,
        home: str,
        destinations: Destinations,
        *,
        month_from: Optional[str] = None,
        month_to: Optional[str] = None,
        one_way: Optional[bool] = None,
        currency: Optional[str] = None,
    ) -> Result:
        """The cheapest month to go, per airport in reach. Months as "YYYY-MM"."""
        return self.call_tool("price_calendar", _drop_none({
            "home": home,
            "destinations": _as_list(destinations),
            "month_from": month_from,
            "month_to": month_to,
            "one_way": one_way,
            "currency": currency,
        }))

    def find_group_trips(
        self,
        homes: Sequence[Union[str, Dict[str, Any]]],
        destinations: Destinations,
        *,
        depart_from: Optional[str] = None,
        depart_to: Optional[str] = None,
        flexible: Optional[bool] = None,
        nights_min: Optional[int] = None,
        nights_max: Optional[int] = None,
        priority: Optional[str] = None,
        same_day: Optional[bool] = None,
        one_way: Optional[bool] = None,
        anywhere: Optional[bool] = None,
        mode: Optional[str] = None,
        currency: Optional[str] = None,
        max_ground_hours: Optional[float] = None,
    ) -> Result:
        """Trips for a group leaving from different towns to meet in one place on the same dates.

        homes: at least two towns, as strings or {"town": "Ithaca, NY", "travellers": 2}.
        """
        home_list = [{"town": h} if isinstance(h, str) else dict(h) for h in homes]
        if len(home_list) < 2:
            raise ValueError("find_group_trips needs at least two home towns; use find_trips for one.")
        return self.call_tool("find_group_trips", _drop_none({
            "homes": home_list,
            "destinations": _as_list(destinations),
            "depart_from": depart_from,
            "depart_to": depart_to,
            "flexible": flexible,
            "nights_min": nights_min,
            "nights_max": nights_max,
            "priority": priority,
            "same_day": same_day,
            "one_way": one_way,
            "anywhere": anywhere,
            "mode": mode,
            "currency": currency,
            "max_ground_hours": max_ground_hours,
        }))

    def send_feedback(
        self,
        kind: str,
        what_happened: str,
        *,
        suggestion: Optional[str] = None,
        search_id: Optional[str] = None,
    ) -> Result:
        """Tell Doorfarer's maker where an answer fell short. kind: "bug", "confusing" or "idea"."""
        return self.call_tool("send_feedback", _drop_none({
            "kind": kind,
            "what_happened": what_happened,
            "suggestion": suggestion,
            "search_id": search_id,
        }))
