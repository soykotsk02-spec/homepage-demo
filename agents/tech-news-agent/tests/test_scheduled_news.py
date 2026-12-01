import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent
import analyzer
from article_delivery import ArticleLedger
from test_analyzer import full_batch, full_model_result, profile


class ScheduledNewsTests(unittest.TestCase):
    def test_short_update_uses_all_new_items_even_from_one_region(self):
        news, raw = full_batch(), full_model_result()
        news["items"], raw["items"] = news["items"][:2], raw["items"][:2]
        for item in raw["items"]:
            item["region"] = "domestic"

        def model(command, prompt, run_dir):
            schema = json.loads((run_dir / "analysis-schema.json").read_text(encoding="utf-8"))
            self.assertEqual(schema["properties"]["items"]["minItems"], 2)
            self.assertEqual(schema["properties"]["items"]["maxItems"], 2)
            (run_dir / "model-output.json").write_text(json.dumps(raw), encoding="utf-8")

        with tempfile.TemporaryDirectory() as folder, patch.object(analyzer, "_run_cli", side_effect=model):
            result = analyzer.analyze(news, profile(), Path(folder), "fixture", short_update=True)
            self.assertEqual(len(result["items"]), 2)
            self.assertEqual(len(result["localConnections"]), 1)

    def test_zero_new_articles_and_unreachable_sources_have_distinct_receipts(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for successes, expected in [(2, "没有新增新闻"), (0, "未能获取新闻")]:
                run = f"run-{successes}"
                news = {"runId": run, "generatedAtUtc": "2026-12-01T12:00:00Z",
                        "successfulSources": successes, "failedSources": 2, "items": []}
                notice = agent.collection_notice(news)
                body, plain = agent.render_report(notice, "test@example.com")
                self.assertIn(expected, plain)
                self.assertIn("20:00", body)
                agent.write_json(root / "deliveries" / (run + ".json"),
                                 {"status": "sent", "recipient": "test@example.com", "runId": run})
                agent.write_json(root / "runs" / run / "analysis.json", notice)
            self.assertEqual(ArticleLedger(root).backfill("test@example.com"), 0)
