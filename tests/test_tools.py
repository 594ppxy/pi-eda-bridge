"""Top-level offline tests for every declared MCP tool.

Covers all 38 tools: ping, account_info, project_info,
schematic_components, pcb_info, drc_run, doctor, invoke, session_list,
session_open, project_create, document_create, document_open,
export_file, order_open, library_search, sch_place_component, sch_wire,
sch_text, sch_modify, sch_delete, pcb_place_component, pcb_track,
pcb_via, pcb_pour, pcb_pad, pcb_text, pcb_modify, pcb_delete,
pcb_rebuild_pour, document_save, import_changes, project_modify,
document_rename, auto_route, doc_api, doc_format, help_search.

No plugin, no network, no EDA required. Run from the repo root:

    python3 -m unittest discover -s tests -v
    # or: python3 -m pytest tests/ -v
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "relay"))
import eda_relay as relay  # noqa: E402

HINTS = ("readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint")


class ToolRegistryTest(unittest.TestCase):
    def test_registry_has_38_unique_tools(self):
        self.assertEqual(len(relay.TOOLS), 38)
        names = [t["name"] for t in relay.TOOLS]
        self.assertEqual(len(set(names)), 38)
        self.assertEqual(set(names), relay.TOOL_NAMES)

    def test_local_and_plugin_partition_covers_all(self):
        self.assertEqual(relay.LOCAL_TOOLS,
                         {"doc_api", "doc_format", "help_search"})
        self.assertFalse(relay.LOCAL_TOOLS & relay.PLUGIN_TOOLS)
        self.assertEqual(relay.LOCAL_TOOLS | relay.PLUGIN_TOOLS,
                         relay.TOOL_NAMES)


class ToolAnnotationsTest(unittest.TestCase):
    """Every tool must carry all four hints as explicit booleans."""

    def test_each_tool_has_four_explicit_boolean_hints(self):
        for tool in relay.TOOLS:
            with self.subTest(tool=tool["name"]):
                ann = tool.get("annotations")
                self.assertIsInstance(ann, dict)
                for hint in HINTS:
                    self.assertIn(hint, ann)
                    # bool is a subclass of int: reject 0/1 explicitly.
                    self.assertIs(type(ann[hint]), bool, hint)

    def test_read_only_tools_are_not_destructive(self):
        for tool in relay.TOOLS:
            ann = tool["annotations"]
            if ann["readOnlyHint"]:
                self.assertFalse(ann["destructiveHint"], tool["name"])

    def test_known_destructive_and_read_only_tools(self):
        by_name = {t["name"]: t["annotations"] for t in relay.TOOLS}
        for name in ("invoke", "sch_delete", "pcb_delete", "auto_route"):
            self.assertTrue(by_name[name]["destructiveHint"], name)
            self.assertFalse(by_name[name]["readOnlyHint"], name)
        for name in ("ping", "account_info", "project_info", "pcb_info",
                     "doc_api", "doc_format", "help_search"):
            self.assertTrue(by_name[name]["readOnlyHint"], name)
            self.assertFalse(by_name[name]["destructiveHint"], name)

    def test_each_tool_has_description_and_object_schema(self):
        for tool in relay.TOOLS:
            with self.subTest(tool=tool["name"]):
                self.assertTrue(tool["description"])
                schema = tool["inputSchema"]
                self.assertEqual(schema["type"], "object")
                self.assertIsInstance(schema.get("properties", {}), dict)


class DocToolsOfflineTest(unittest.TestCase):
    """The three relay-local tools run offline, without the plugin."""

    def test_doc_api_classes(self):
        out = relay._doc_api({"action": "classes"})
        self.assertGreater(out["counts"]["classes"], 100)
        self.assertGreater(out["counts"]["methods"], 1000)
        self.assertTrue(out["namespaces"])

    def test_doc_api_search(self):
        out = relay._doc_api({"action": "search", "query": "getRatlines"})
        self.assertTrue(out)

    def test_doc_api_unknown_class_raises(self):
        with self.assertRaises(RuntimeError):
            relay._doc_api({"action": "class",
                            "className": "No_Such_Class_XYZ"})

    def test_doc_format_sections(self):
        out = relay._doc_format({})
        self.assertTrue(out["sections"])

    def test_help_search_lists_all_38(self):
        out = relay._help_search({})
        self.assertEqual(out["count"], 38)

    def test_help_search_keyword_filters(self):
        out = relay._help_search({"keyword": "pcb"})
        self.assertGreater(out["count"], 0)
        self.assertLess(out["count"], 38)


if __name__ == "__main__":
    unittest.main()
