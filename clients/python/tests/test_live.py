"""Live smoke test against https://doorfarer.com/mcp. Opt in: DOORFARER_LIVE=1 python -m unittest tests.test_live"""
import datetime
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from doorfarer import Client, TripNotFoundError  # noqa: E402


@unittest.skipUnless(os.environ.get("DOORFARER_LIVE") == "1", "set DOORFARER_LIVE=1 to run against doorfarer.com")
class LiveSmoke(unittest.TestCase):
    def test_find_then_details(self):
        client = Client()
        start = datetime.date.today() + datetime.timedelta(days=60)
        found = client.find_trips("Leeds", ["DUB"], depart_from=start.isoformat(),
                                  depart_to=(start + datetime.timedelta(days=6)).isoformat(),
                                  nights_min=2, nights_max=4)
        self.assertEqual(client.server_info["name"].lower().startswith("door"), True)
        self.assertTrue(found["rows"], found.text)
        trip_id = found["rows"][0]["id"]
        details = client.trip_details(trip_id)
        self.assertEqual(details["trip_id"], trip_id)
        self.assertTrue(details["ics_url"].startswith("https://"))
        self.assertIn("Leave home", details.text)

    def test_unknown_trip_id(self):
        with self.assertRaises(TripNotFoundError):
            Client().trip_details("t_zzzzzzzz")


if __name__ == "__main__":
    unittest.main()
