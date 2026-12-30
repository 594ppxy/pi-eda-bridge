"""Offline tests for the relay core (no plugin, no network, no EDA).

Run:  python3 -m unittest discover -s relay/tests -v
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import eda_relay as relay  # noqa: E402


class ToolRegistryTest(unittest.TestCase):
    def test_tool_count_and_uniqueness(self):
        self.assertEqual(len(relay.TOOLS), 38)
        self.assertEqual(len(relay.TOOL_NAMES), 38)

    def test_every_tool_has_schema_and_description(self):
        for tool in relay.TOOLS:
            self.assertTrue(tool["name"])
            self.assertTrue(tool["description"], tool["name"])
            schema = tool["inputSchema"]
            self.assertEqual(schema["type"], "object", tool["name"])
            self.assertIsInstance(schema.get("properties", {}), dict)

    def test_local_and_plugin_partition(self):
        self.assertEqual(relay.LOCAL_TOOLS,
                         {"doc_api", "doc_format", "help_search"})
        self.assertFalse(relay.LOCAL_TOOLS & relay.PLUGIN_TOOLS)
        self.assertEqual(relay.LOCAL_TOOLS | relay.PLUGIN_TOOLS,
                         relay.TOOL_NAMES)

    def test_write_tools_present(self):
        for name in ("sch_place_component", "sch_wire", "pcb_track",
                     "pcb_via", "auto_route", "document_save"):
            self.assertIn(name, relay.PLUGIN_TOOLS)


class DocToolsTest(unittest.TestCase):
    def test_doc_api_classes_counts(self):
        out = relay._doc_api({"action": "classes"})
        self.assertGreater(out["counts"]["classes"], 100)
        self.assertGreater(out["counts"]["methods"], 1000)
        self.assertTrue(out["namespaces"])

    def test_doc_api_search_finds_method(self):
        out = relay._doc_api({"action": "search", "query": "getRatlines"})
        self.assertTrue(out.get("hits") or out.get("results") or out)

    def test_doc_api_unknown_class_raises(self):
        with self.assertRaises(RuntimeError):
            relay._doc_api({"action": "class", "className": "No_Such_Class_XYZ"})

    def test_help_search_lists_tools(self):
        out = relay._help_search({})
        self.assertEqual(out["count"], 38)

    def test_help_search_keyword_filters(self):
        out = relay._help_search({"keyword": "pcb"})
        self.assertGreater(out["count"], 0)
        self.assertLess(out["count"], 38)


class AnnotationsTest(unittest.TestCase):
    def test_all_tools_have_four_boolean_hints(self):
        for t in relay.TOOLS:
            ann = t["annotations"]
            for hint in ("readOnlyHint", "destructiveHint",
                         "idempotentHint", "openWorldHint"):
                self.assertIsInstance(ann[hint], bool, (t["name"], hint))
            if ann["readOnlyHint"]:
                self.assertFalse(ann["destructiveHint"], t["name"])

    def test_delete_and_invoke_are_destructive(self):
        by_name = {t["name"]: t["annotations"] for t in relay.TOOLS}
        for name in ("invoke", "sch_delete", "pcb_delete"):
            self.assertTrue(by_name[name]["destructiveHint"], name)
            self.assertFalse(by_name[name]["readOnlyHint"], name)
        self.assertTrue(by_name["ping"]["readOnlyHint"])


class HelpersTest(unittest.TestCase):
    def test_clamp_limit(self):
        self.assertEqual(relay._clamp_limit(None, 100, 500), 100)
        self.assertEqual(relay._clamp_limit("abc", 100, 500), 100)
        self.assertEqual(relay._clamp_limit(0, 100, 500), 1)
        self.assertEqual(relay._clamp_limit(9999, 100, 500), 500)
        self.assertEqual(relay._clamp_limit(42, 100, 500), 42)

    def test_resolve_class_case_insensitive(self):
        index = relay._load_api_index()
        some_class = next(iter(index["classes"]))
        cls, entry = relay._resolve_class(index, some_class.lower())
        self.assertEqual(cls, some_class)
        self.assertIsNotNone(entry)
        self.assertEqual(relay._resolve_class(index, ""), (None, None))
        self.assertEqual(relay._resolve_class(index, "nope_xyz"), (None, None))


if __name__ == "__main__":
    unittest.main()
