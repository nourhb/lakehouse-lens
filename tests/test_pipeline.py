import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pipeline


ROWS = [
    {"order_id": "1", "order_date": "2026-12-01", "amount_cad": "10", "email": "a@example.ca"},
    {"order_id": "2", "order_date": "2026-12-01", "amount_cad": "-5", "email": "bad"},
    {"order_id": "2", "order_date": "2026-12-02", "amount_cad": "20", "email": "b@example.ca"},
    {"order_id": "3", "order_date": "2026-12-02", "amount_cad": "", "email": "c@example.ca"},
]


class PipelineChecks(unittest.TestCase):
    def test_quarantine_collects_every_bad_row_once(self):
        checks, quarantine, score = pipeline.run_checks(
            ROWS, "order_id", ["order_id", "amount_cad"],
            {"amount_cad": (0, 100000)}, "email")
        self.assertEqual(quarantine, [1, 2, 3])
        self.assertLess(score, 100)
        statuses = {c["name"]: c["status"] for c in checks}
        self.assertEqual(statuses["Primary key uniqueness"], "fail")
        self.assertEqual(statuses["Email format"], "warn")

    def test_profile_counts_nulls(self):
        profile = {p["column"]: p for p in pipeline.profile(ROWS)}
        self.assertEqual(profile["amount_cad"]["nulls"], 1)
        self.assertEqual(profile["order_id"]["unique"], 3)

    def test_volume_flags_spike(self):
        rows = []
        for day in range(1, 11):
            rows += [{"d": f"2026-12-{day:02d}"}] * 50
        rows += [{"d": "2026-12-11"}] * 300
        volume = pipeline.daily_volume(rows, "d")
        self.assertTrue(volume[-1]["anomaly"])


if __name__ == "__main__":
    unittest.main()
