#!/usr/bin/env python3
"""Focused unit tests for the WhatsApp style-RAG ingestion safeguards."""
from __future__ import annotations

import contextlib
import io
import os
import sys
import unittest
from typing import Any
from unittest.mock import Mock, patch

import requests

import wa_style_rag
import wa_style_rag_server

SUPABASE_ENV = {"SUPABASE_URL": "https://supabase.test/", "SUPABASE_SERVICE_ROLE_KEY": "service-key"}
CANDIDATE = {
    "source_outbound_message_id": "main:abc",
    "incoming_text": "Bist du morgen erreichbar?",
    "outgoing_text": "Ja safe, schick einfach kurz wann.",
    "language": "de",
    "chat_kind": "direct",
    "intent": "availability",
    "eligible_for_retrieval": True,
    "is_sensitive": False,
    "metadata": {"sanitized": True},
}


def json_response(payload: Any, status: int = 200) -> Mock:
    response = Mock()
    response.status_code = status
    response.json.return_value = payload
    if status >= 400:
        response.raise_for_status.side_effect = requests.HTTPError(f"{status} error", response=response)
    else:
        response.raise_for_status.return_value = None
    return response


class StyleRagSanitizationTests(unittest.TestCase):
    def test_redact_text_removes_direct_identifiers_and_normalizes_space(self) -> None:
        source = "  Reach me at max@example.com, +49 151 23456789 — https://example.com/a?x=1  "
        result = wa_style_rag.redact_text(source)
        self.assertEqual(result, "Reach me at [email], [phone] — [link]")

    def test_sensitive_content_is_not_eligible_for_style_retrieval(self) -> None:
        self.assertFalse(wa_style_rag.is_style_eligible("Can you send the invoice?", "I'll check the payment."))

    def test_short_casual_exchange_is_eligible(self) -> None:
        self.assertTrue(wa_style_rag.is_style_eligible("Bist du morgen erreichbar?", "Ja safe, schick einfach kurz wann."))

    def test_retrieval_text_uses_only_redacted_content(self) -> None:
        text = wa_style_rag.build_retrieval_text(
            "Can you email max@example.com?",
            "Ja, schick den Link an +49 151 23456789.",
            "de",
            "direct",
            "follow_up",
        )
        self.assertNotIn("max@example.com", text)
        self.assertNotIn("23456789", text)
        self.assertIn("[email]", text)
        self.assertIn("[phone]", text)


class StyleRagFormatTests(unittest.TestCase):
    def test_prompt_examples_are_capped_and_do_not_expose_source_identifiers(self) -> None:
        rows = [
            {
                "incoming_text": "Bist du morgen erreichbar?",
                "outgoing_text": "Ja safe, schick einfach kurz wann.",
                "language": "de",
                "chat_kind": "direct",
                "intent": "availability",
                "source_outbound_message_id": "main:private-id",
            }
        ]
        rendered = wa_style_rag.format_style_examples(rows, language=None, limit=1, max_chars=500)
        self.assertIn("Incoming: Bist du morgen erreichbar?", rendered)
        self.assertIn("Operator replied: Ja safe, schick einfach kurz wann.", rendered)
        self.assertNotIn("private-id", rendered)


class StyleRagUpsertTests(unittest.TestCase):
    def test_upsert_payload_splits_large_index_requests_into_bounded_batches(self) -> None:
        response = Mock()
        response.raise_for_status.return_value = None
        payload = [{"source_outbound_message_id": str(index)} for index in range(101)]
        with patch.object(wa_style_rag.requests, "post", return_value=response) as post:
            wa_style_rag.upsert_payload("https://example.test", "test-key", payload, batch_size=50)

        self.assertEqual(post.call_count, 3)
        self.assertEqual([len(call.kwargs["json"]) for call in post.call_args_list], [50, 50, 1])


class StyleRagSupabaseTests(unittest.TestCase):
    def setUp(self) -> None:
        self.stderr = io.StringIO()
        for context in (
            patch.dict(os.environ, SUPABASE_ENV),
            patch.object(wa_style_rag, "load_runtime_env", lambda: None),
            patch.object(wa_style_rag_server, "load_runtime_env", lambda: None),
            patch.object(wa_style_rag, "embed_texts", side_effect=lambda texts: ([[0.0] * 384 for _ in texts], "local")),
            contextlib.redirect_stderr(self.stderr),
        ):
            context.__enter__()
            self.addCleanup(context.__exit__, None, None, None)

    def query(self, response: Any) -> tuple[str, Mock]:
        with patch.object(wa_style_rag.requests, "post", **response) as post:
            return wa_style_rag.query_examples("Hast du morgen Zeit?", "de", "direct", 4), post

    def test_query_calls_the_search_function_and_renders_the_rows(self) -> None:
        rendered, post = self.query({"return_value": json_response([dict(CANDIDATE, similarity=0.8)])})
        self.assertEqual(post.call_args.args[0], "https://supabase.test/rest/v1/rpc/whatsapp_style_search")
        self.assertIn("query_embedding", post.call_args.kwargs["json"])
        self.assertIn("Operator replied: Ja safe, schick einfach kurz wann.", rendered)
        self.assertEqual(self.stderr.getvalue(), "")

    def test_empty_result_is_logged_without_query_text(self) -> None:
        rendered, _ = self.query({"return_value": json_response([])})
        self.assertEqual(rendered, "")
        self.assertEqual(self.stderr.getvalue(), "[style-rag] RETRIEVAL_EMPTY rows=0\n")

    def test_missing_settings_are_an_error(self) -> None:
        with patch.dict(os.environ, {"SUPABASE_URL": ""}), self.assertRaises(RuntimeError):
            self.query({"return_value": json_response([])})
        self.assertIn("[style-rag] RETRIEVAL_ERROR error=RuntimeError", self.stderr.getvalue())

    def test_one_shot_query_fails_open_with_a_logged_error(self) -> None:
        stdout = io.StringIO()
        argv = ["wa_style_rag.py", "query", "--query", "Hast du morgen Zeit?", "--language", "de"]
        with patch.object(sys, "argv", argv), patch.object(
            wa_style_rag.requests, "post", return_value=json_response({}, status=503)
        ), contextlib.redirect_stdout(stdout):
            self.assertEqual(wa_style_rag.main(), 0)
        self.assertEqual(stdout.getvalue(), "\n")
        self.assertEqual(self.stderr.getvalue(), "[style-rag] RETRIEVAL_ERROR error=HTTPError status=503\n")

    def test_index_writes_the_examples_with_their_embeddings(self) -> None:
        with patch.object(wa_style_rag, "candidates", return_value=[dict(CANDIDATE)]), patch.object(
            wa_style_rag.requests, "post", return_value=json_response(None)
        ) as post:
            result = wa_style_rag.index_examples(100)
        self.assertEqual(result, {"ok": True, "candidates": 1, "indexed": 1, "model": "local"})
        self.assertTrue(post.call_args.args[0].startswith("https://supabase.test/rest/v1/whatsapp_style_examples?"))
        example = post.call_args.kwargs["json"][0]
        self.assertEqual(len(example["embedding"]), 384)
        self.assertEqual(len(example["content_hash"]), 64)

    def test_index_failure_is_logged_and_raised(self) -> None:
        with patch.object(wa_style_rag, "candidates", return_value=[dict(CANDIDATE)]), patch.object(
            wa_style_rag.requests, "post", side_effect=requests.ConnectionError("refused")
        ), self.assertRaises(requests.ConnectionError):
            wa_style_rag.index_examples(100)
        self.assertEqual(self.stderr.getvalue(), "[style-rag] INDEX_ERROR error=ConnectionError\n")

    def test_worker_loads_the_model_before_it_reports_ready_and_survives_errors(self) -> None:
        stdout = io.StringIO()
        requests_in = io.StringIO('{"id": 1, "query": "Hast du morgen Zeit?", "language": "de"}\nnot json\n')
        with patch.object(wa_style_rag_server, "embed_texts") as embed, patch.object(
            wa_style_rag.requests, "post", return_value=json_response([dict(CANDIDATE)])
        ), patch.object(sys, "stdin", requests_in), contextlib.redirect_stdout(stdout):
            self.assertEqual(wa_style_rag_server.main(), 0)
        embed.assert_called_once_with(["warmup"])
        ready, answer, broken = stdout.getvalue().splitlines()
        self.assertEqual(ready, '{"ready": true}')
        self.assertIn("Ja safe", answer)
        self.assertIn('"ok": false', broken)


if __name__ == "__main__":
    unittest.main()
