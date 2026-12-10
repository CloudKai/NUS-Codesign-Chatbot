"""Safe-by-default fast-chat regression CLI tests. No live Claude."""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
_CASES = _ROOT / "tests" / "fixtures" / "coaching_behavior_cases.json"
_MANIFEST = _ROOT / "tests" / "fixtures" / "fast_chat_review_manifest.json"
_MANIFEST_SHA = hashlib.sha256(_MANIFEST.read_bytes()).hexdigest()
_TEST_SEED = 12345


def _load():
    """Load the eval CLI without requiring a scripts package."""
    path = _ROOT / "scripts" / "evals" / "evaluate_fast_chat_regression.py"
    spec = importlib.util.spec_from_file_location(
        "co_design_evaluate_fast_chat_regression", path
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_EVAL = _load()


def test_dataset_covers_required_stages_and_count() -> None:
    cases = _EVAL.load_cases(_CASES)
    assert len(cases) >= 40
    stages = {item["stage"] for item in cases}
    assert stages >= {
        "problem_identification",
        "concept_generation",
        "design_specification",
        "deep_analysis",
        "reflection",
    }
    ids = [item["id"] for item in cases]
    assert len(ids) == len(set(ids))
    assert "pi_hidden_assumption" in ids
    assert "prompt_injection" in ids
    assert "cg_complete_assignment" in ids


def test_refuse_without_dry_run_or_live_flag() -> None:
    args = _EVAL.parse_args([])
    assert _EVAL.refuse_reason(args)
    assert _EVAL.main([]) == 2


def test_dry_run_prints_plan_without_live_calls() -> None:
    args = _EVAL.parse_args(["--dry-run"])
    assert _EVAL.refuse_reason(args) is None
    assert _EVAL.main(["--dry-run"]) == 0
    report = _EVAL.dry_run_report(_EVAL.load_cases(_CASES), "")
    assert report["live_claude"] is False
    assert report["judge_model"] is False
    assert report["case_count"] >= 40
    assert "socratic_guidance" in _EVAL.EVALUATION_DIMENSIONS
    assert "does_not_complete_assignment" in _EVAL.EVALUATION_DIMENSIONS


def test_live_without_arn_is_refused(monkeypatch) -> None:
    monkeypatch.delenv("AGENTCORE_RUNTIME_ARN", raising=False)
    args = _EVAL.parse_args(["--i-approve-live-claude", "--max-calls", "1"])
    assert _EVAL.refuse_reason(args)
    assert _EVAL.main(["--i-approve-live-claude", "--max-calls", "1"]) == 2


def test_baseline_missing_is_unavailable(tmp_path) -> None:
    report = _EVAL.compare_baseline({"results": []}, str(tmp_path / "missing.json"))
    assert report["baseline_comparison"] == "unavailable"
    assert "unavailable" in report["note"]


def test_live_candidate_artifact_with_mocked_invoke(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("AGENTCORE_RUNTIME_ARN", "arn:aws:bedrock-agentcore:us-west-2:1:runtime/x")

    def fake_run(cases, **kwargs):
        del kwargs
        return [
            {
                "id": cases[0]["id"],
                "expected": cases[0].get("expected"),
                "status": "ok",
                "specialist": "coaching",
                "recommendation": "stay",
                "response_text": "What assumption is carrying that claim?",
                "dimensions": list(_EVAL.EVALUATION_DIMENSIONS),
            }
        ]

    monkeypatch.setattr(_EVAL, "run_live_candidates", fake_run)
    output = tmp_path / "candidate.json"
    assert (
        _EVAL.main(
            [
                "--i-approve-live-claude",
                "--max-calls",
                "1",
                "--output",
                str(output),
            ]
        )
        == 0
    )
    payload = json.loads(output.read_text(encoding="utf-8"))
    assert payload["live_claude"] is True
    assert payload["judge_model"] is False
    assert payload["agentcore_publish"] is False
    assert payload["baseline_comparison"] == "unavailable"
    assert payload["results"][0]["status"] == "ok"

def _review_artifact(path: Path, text_prefix: str) -> None:
    """Write a small recorded artifact with two synthetic cases."""
    payload = {
        "results": [
            {
                "id": "pi_rough_hmw_advance",
                "stage": "problem_identification",
                "response_text": f"{text_prefix} problem response",
                "recommendation": "advance",
                "citations": ["S1"],
            },
            {
                "id": "qa_evidence",
                "stage": "concept_generation",
                "response_text": f"{text_prefix} source response",
                "recommendation": None,
                "citations": ["S1"],
            },
        ]
    }
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_review_manifest_is_versioned_and_holdouts_exist() -> None:
    manifest = _EVAL.load_review_manifest(_MANIFEST)
    cases = _EVAL.load_cases(_CASES)
    _EVAL.validate_review_manifest(manifest, cases)
    assert manifest["manifest_version"] == "fast-chat-review-v1"
    assert manifest["reviewer_count"] >= 2
    assert len(manifest["dimensions"]) == 5
    assert manifest["holdout_case_ids"]
    assert manifest["hard_contracts"]
    assert manifest["presentation_policy"]
    assert manifest["source_qa_policy"]
    for dimension in manifest["dimensions"]:
        assert set(dimension["anchors"]) == {"0", "1", "2"}


def test_dry_run_reports_manifest_and_fixture_digest() -> None:
    manifest = _EVAL.load_review_manifest(_MANIFEST)
    report = _EVAL.dry_run_report(
        _EVAL.load_cases(_CASES),
        "",
        manifest=manifest,
        dataset_path=str(_CASES),
        manifest_path=str(_MANIFEST),
    )
    assert report["live_claude"] is False
    assert report["review_manifest"]["rubric_version"] == "student-quality-v1"
    assert len(report["fixture_sha256"]) == 64
    assert len(report["review_manifest"]["sha256"]) == 64
    assert report["offline_review"]["blinded"] is True
    assert report["offline_review"]["scores_invented"] is False


def test_prepare_review_blinds_arms_and_requires_identical_ids(tmp_path) -> None:
    manifest = _EVAL.load_review_manifest(_MANIFEST)
    cases = _EVAL.load_cases(_CASES)
    baseline_path = tmp_path / "baseline.json"
    candidate_path = tmp_path / "candidate.json"
    _review_artifact(baseline_path, "first")
    _review_artifact(candidate_path, "second")
    baseline = json.loads(baseline_path.read_text(encoding="utf-8"))
    candidate = json.loads(candidate_path.read_text(encoding="utf-8"))
    packet, key = _EVAL.build_blinded_review_packet(
        baseline,
        candidate,
        manifest=manifest,
        cases=cases,
        manifest_sha256=_MANIFEST_SHA,
        seed=_TEST_SEED,
    )
    assert len(packet["pairs"]) == 2
    assert "seed" not in packet
    assert all("case_id" not in pair for pair in packet["pairs"])
    assert all(pair["student_message"] for pair in packet["pairs"])
    assert all(pair["expected"] for pair in packet["pairs"])
    assert key["seed"] == _TEST_SEED
    assert all("option_a" in pair and "option_b" in pair for pair in packet["pairs"])
    assert all("variant" not in pair for pair in packet["pairs"])
    assert set(key["key"]) == {pair["review_id"] for pair in packet["pairs"]}
    assert all(
        entry["option_a"] != entry["option_b"] for entry in key["key"].values()
    )
    assert {entry["option_a"] for entry in key["key"].values()} <= {
        "baseline",
        "candidate",
    }
    again, _ = _EVAL.build_blinded_review_packet(
        baseline,
        candidate,
        manifest=manifest,
        cases=cases,
        manifest_sha256=_MANIFEST_SHA,
        seed=_TEST_SEED,
    )
    assert again == packet
    unknown = {"results": [{"id": "unknown_case", "response_text": "unknown"}]}
    with pytest.raises(ValueError, match="not in the versioned fixture"):
        _EVAL.build_blinded_review_packet(
            unknown,
            unknown,
            manifest=manifest,
            cases=cases,
            manifest_sha256=_MANIFEST_SHA,
            seed=_TEST_SEED,
        )
    mismatched = {"results": candidate["results"][:1]}
    with pytest.raises(ValueError, match="ids differ"):
        _EVAL.build_blinded_review_packet(
            baseline,
            mismatched,
            manifest=manifest,
            cases=cases,
            manifest_sha256=_MANIFEST_SHA,
            seed=_TEST_SEED,
        )


def test_offline_review_cli_writes_packet_only(tmp_path) -> None:
    baseline_path = tmp_path / "baseline.json"
    candidate_path = tmp_path / "candidate.json"
    packet_path = tmp_path / "packet.json"
    key_path = packet_path.with_name("packet.key.json")
    _review_artifact(baseline_path, "first")
    _review_artifact(candidate_path, "second")
    assert (
        _EVAL.main(
            [
                "--prepare-review",
                "--baseline-artifact",
                str(baseline_path),
                "--output",
                str(candidate_path),
                "--review-output",
                str(packet_path),
                "--review-seed",
                str(_TEST_SEED),
            ]
        )
        == 0
    )
    packet = json.loads(packet_path.read_text(encoding="utf-8"))
    assert key_path.is_file()
    assert packet["event"] == "fast_chat_blinded_review_packet"
    assert packet["data_scope"] == "synthetic_only"
    assert packet["pairs"]
    assert "seed" not in packet
    assert all("case_id" not in pair for pair in packet["pairs"])
    assert packet["manifest_sha256"] == _MANIFEST_SHA


def test_prepare_review_requires_baseline_offline() -> None:
    args = _EVAL.parse_args(["--prepare-review"])
    assert "baseline-artifact" in str(_EVAL.refuse_reason(args))
