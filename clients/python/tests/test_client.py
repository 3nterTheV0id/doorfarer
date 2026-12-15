"""Offline tests against a local fake MCP server. Run: python -m unittest discover -s tests"""
import io
import json
import os
import sys
import threading
import unittest
from contextlib import redirect_stdout, redirect_stderr
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from doorfarer import Client, HTTPError, ProtocolError, ToolError, TripNotFoundError  # noqa: E402
from doorfarer import cli  # noqa: E402

FIND_STRUCTURED = {"status": "ok", "rows_total": 1, "search_id": "s_test",
                   "rows": [{"id": "t_abc12345", "origin": "LBA", "destination": "DUB"}]}


class FakeMCP(BaseHTTPRequestHandler):
    calls = []
    mode = "json"

    def log_message(self, *args):
        pass

    def _send(self, status, payload, content_type="application/json"):
        body = b"" if payload is None else (payload if isinstance(payload, bytes) else json.dumps(payload).encode())
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        msg = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        FakeMCP.calls.append({"msg": msg, "headers": dict(self.headers)})
        if FakeMCP.mode == "http500":
            return self._send(500, {"jsonrpc": "2.0", "error": {"code": -32603, "message": "boom"}})
        method = msg.get("method")
        if "id" not in msg:
            return self._send(202, None)
        if method == "initialize":
            result = {"protocolVersion": "2025-06-18", "serverInfo": {"name": "fake", "version": "1"},
                      "capabilities": {"tools": {}}, "instructions": "be nice"}
        elif method == "tools/list":
            result = {"tools": [{"name": "find_trips", "description": "Finds trips. More."}]}
        elif method == "tools/call":
            name = msg["params"]["name"]
            args = msg["params"]["arguments"]
            if name == "find_trips":
                result = {"content": [{"type": "text", "text": "Top pick: LBA to DUB"}],
                          "structuredContent": FIND_STRUCTURED}
            elif name == "trip_details" and args["trip_id"] == "t_gone":
                result = {"content": [{"type": "text", "text": "We don't have a trip with this id: it may be mistyped."}],
                          "isError": True}
            elif name == "trip_details":
                result = {"content": [{"type": "text", "text": "Trip t_abc12345: Leeds to Dublin"}],
                          "structuredContent": {"trip_id": args["trip_id"], "ics_url": "https://x/ics"}}
            elif name == "nojson":
                result = {"content": [{"type": "text", "text": json.dumps({"a": 1})}]}
            else:
                result = {"content": [{"type": "text", "text": "Unknown tool: " + name}], "isError": True}
        else:
            return self._send(200, {"jsonrpc": "2.0", "id": msg["id"],
                                    "error": {"code": -32601, "message": "Method not found"}})
        reply = {"jsonrpc": "2.0", "id": msg["id"], "result": result}
        if FakeMCP.mode == "sse":
            return self._send(200, ("event: message\ndata: " + json.dumps(reply) + "\n\n").encode(),
                              "text/event-stream")
        self._send(200, reply)


class ClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), FakeMCP)
        cls.url = "http://127.0.0.1:%d/mcp" % cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        FakeMCP.calls = []
        FakeMCP.mode = "json"
        self.client = Client(url=self.url, timeout=5)

    def test_handshake_once_then_calls(self):
        self.client.find_trips("Leeds", "DUB", depart_from="2027-02-26", depart_to="2027-02-28")
        self.client.trip_details("t_abc12345")
        methods = [c["msg"]["method"] for c in FakeMCP.calls]
        self.assertEqual(methods, ["initialize", "notifications/initialized", "tools/call", "tools/call"])
        self.assertEqual(self.client.server_info["name"], "fake")
        self.assertEqual(self.client.instructions, "be nice")

    def test_headers(self):
        self.client.list_tools()
        h = FakeMCP.calls[0]["headers"]
        self.assertEqual(h["Content-Type"], "application/json")
        self.assertIn("text/event-stream", h["Accept"])
        self.assertIn("application/json", h["Accept"])
        self.assertTrue(h["User-Agent"].startswith("doorfarer-python/"))

    def test_find_trips_arguments_and_result(self):
        r = self.client.find_trips("Leeds", "DUB", depart_from="2027-02-26", depart_to="2027-02-28",
                                   nights_min=2, nights_max=3, travellers=2)
        args = FakeMCP.calls[-1]["msg"]["params"]["arguments"]
        self.assertEqual(args, {"home": "Leeds", "destinations": ["DUB"], "dates": "from_user",
                                "depart_from": "2027-02-26", "depart_to": "2027-02-28",
                                "nights_min": 2, "nights_max": 3, "travellers": 2})
        self.assertEqual(r["rows"][0]["id"], "t_abc12345")
        self.assertEqual(r.text, "Top pick: LBA to DUB")
        self.assertIsInstance(r, dict)

    def test_find_trips_requires_dates(self):
        with self.assertRaises(ValueError) as ctx:
            self.client.find_trips("Leeds", ["DUB"])
        self.assertIn("flexible", str(ctx.exception))
        self.assertEqual(FakeMCP.calls, [])

    def test_flexible(self):
        self.client.find_trips("Leeds", ["DUB"], dates="flexible")
        self.assertEqual(FakeMCP.calls[-1]["msg"]["params"]["arguments"]["dates"], "flexible")

    def test_expired_trip_id(self):
        with self.assertRaises(TripNotFoundError) as ctx:
            self.client.trip_details("t_gone")
        self.assertIn("find_trips again", str(ctx.exception))
        self.assertIsInstance(ctx.exception, ToolError)

    def test_unknown_tool(self):
        with self.assertRaises(ToolError) as ctx:
            self.client.call_tool("nope")
        self.assertNotIsInstance(ctx.exception, TripNotFoundError)
        self.assertIn("Unknown tool", str(ctx.exception))

    def test_text_json_fallback(self):
        self.assertEqual(self.client.call_tool("nojson")["a"], 1)

    def test_sse_reply(self):
        FakeMCP.mode = "sse"
        r = self.client.find_trips("Leeds", "DUB", depart_from="2027-02-26")
        self.assertEqual(r["search_id"], "s_test")

    def test_http_error(self):
        FakeMCP.mode = "http500"
        with self.assertRaises(HTTPError) as ctx:
            self.client.list_tools()
        self.assertEqual(ctx.exception.status, 500)
        self.assertIn("boom", str(ctx.exception))

    def test_unreachable(self):
        with self.assertRaises(HTTPError):
            Client(url="http://127.0.0.1:9/mcp", timeout=2).list_tools()

    def test_group_needs_two(self):
        with self.assertRaises(ValueError):
            self.client.find_group_trips(["Leeds"], "DUB")

    def test_group_homes_normalised(self):
        try:
            self.client.find_group_trips(["Leeds", {"town": "York", "travellers": 2}], "DUB", flexible=True)
        except ToolError:
            pass
        args = FakeMCP.calls[-1]["msg"]["params"]["arguments"]
        self.assertEqual(args["homes"], [{"town": "Leeds"}, {"town": "York", "travellers": 2}])

    def test_cli_find_and_details(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = cli.main(["--url", self.url, "find", "--from", "Leeds", "--to", "DUB",
                             "--date", "2027-02-26", "--nights", "2-3"])
        self.assertEqual(code, 0)
        self.assertIn("Top pick", out.getvalue())
        args = FakeMCP.calls[-1]["msg"]["params"]["arguments"]
        self.assertEqual((args["depart_to"], args["nights_min"], args["nights_max"]), ("2027-02-26", 2, 3))
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(cli.main(["--url", self.url, "--json", "details", "t_abc12345"]), 0)
        self.assertEqual(json.loads(out.getvalue())["ics_url"], "https://x/ics")

    def test_cli_error_exit(self):
        err = io.StringIO()
        with redirect_stderr(err):
            self.assertEqual(cli.main(["--url", self.url, "details", "t_gone"]), 1)
        self.assertIn("find_trips", err.getvalue())


if __name__ == "__main__":
    unittest.main()
