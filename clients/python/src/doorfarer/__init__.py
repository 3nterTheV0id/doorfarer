"""Official Python client for Doorfarer (https://doorfarer.com).

Doorfarer is a hosted MCP server (no API key, no signup). This package wraps its
five tools as plain Python methods using only the standard library::

    from doorfarer import Client

    client = Client()
    trips = client.find_trips("Leeds", ["DUB"], depart_from="2027-02-26", depart_to="2027-02-28")
    print(trips.text)                       # the human-readable answer
    trip_id = trips["rows"][0]["id"]       # structured data is a normal dict
    print(client.trip_details(trip_id).text)

Docs: https://doorfarer.com/docs/mcp
"""
from .client import (
    DEFAULT_URL,
    Client,
    DoorfarerError,
    HTTPError,
    ProtocolError,
    Result,
    ToolError,
    TripNotFoundError,
)

__version__ = "0.1.0"

__all__ = [
    "DEFAULT_URL",
    "Client",
    "DoorfarerError",
    "HTTPError",
    "ProtocolError",
    "Result",
    "ToolError",
    "TripNotFoundError",
    "__version__",
]
