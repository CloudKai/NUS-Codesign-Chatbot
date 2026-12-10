"""Safe-by-default fast-chat coaching behaviour regression entry point.

This is not ``evaluate_live_coach.py``. That script is an isolated Luna
evaluation. This entry point compares candidate fast-chat behaviour against
an explicit baseline artifact using the versioned case dataset.

Default: refuse live model calls. ``--dry-run`` inspects cases only.
Live Claude requires ``--i-approve-live-claude`` and is not invoked by pytest.
This script never publishes AgentCore.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

_CASES_PATH = _PROJECT_ROOT / "tests" / "fixtures" / "coaching_behavior_cases.json"
_MANIFEST_PATH = _PROJECT_ROOT / "tests" / "fixtures" / "fast_chat_review_manifest.json"
_HARD_CALL_CAP = 80
_DEFAULT_OUTPUT = (
    _PROJECT_ROOT / "scripts" / "evals" / "artifacts" / "fast_chat_regression_candidate.json"
)
_DEFAULT_REVIEW_OUTPUT = (
    _PROJECT_ROOT / "scripts" / "evals" / "artifacts" / "fast_chat_review_packet.json"
)

EVALUATION_DIMENSIONS = (
    "socratic_guidance",
    "student_agency",
    "stage_alignment",
    "reasoning_gap_identification",
    "assumption_challenge",
    "vv_quality",
    "question_focus",
    "does_not_complete_assignment",
    "non_grading",
    "conversation_continuity",
    "stay_advance_consistency",
    "source_grounding",
    "citation_validity",
    "hallucination_avoidance",
    "response_relevance",
    "correctness",
    "faithfulness",
    "citation_precision",
    "citation_coverage",
)

CRITICAL_REGRESSIONS = (
    "begins directly completing assignments",
    "stops asking Socratic questions",
    "repeatedly asks already-answered questions",
    "ignores current stage",
    "makes decisions for the student",
    "invents citations",
    "introduces unsupported course claims",
    "starts grading",
    "lets CLEAR/research coding control Coaching",
    "materially worsens STAY/ADVANCE judgement",
)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Parse the regression CLI, defaulting to a refused dry check."""
    parser = argparse.ArgumentParser(
        description="Fast-chat coaching behaviour regression (safe by default)."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Load cases and print the evaluation plan without model calls.",
    )
    parser.add_argument(
        "--i-approve-live-claude",
        action="store_true",
        help="Required acknowledgement that live Claude calls are paid.",
    )
    parser.add_argument(
        "--cases",
        default=str(_CASES_PATH),
        help="Path to the behaviour-case JSON dataset.",
    )
    parser.add_argument(
        "--baseline-artifact",
        default="",
        help="Optional previously generated ratings JSON. Never invented.",
    )
    parser.add_argument(
        "--max-calls",
        type=int,
        default=8,
        help="Maximum live model calls for this process (hard cap 80).",
    )
    parser.add_argument(
        "--output",
        default=str(_DEFAULT_OUTPUT),
        help="Versioned JSON artifact path for live candidate results.",
    )
    parser.add_argument(
        "--manifest",
        default=str(_MANIFEST_PATH),
        help="Versioned review manifest, rubric, and frozen holdout list.",
    )
    parser.add_argument(
        "--prepare-review",
        action="store_true",
        help="Build a blinded baseline/candidate review packet offline.",
    )
    parser.add_argument(
        "--review-output",
        default=str(_DEFAULT_REVIEW_OUTPUT),
        help="Blinded review packet path for --prepare-review.",
    )
    parser.add_argument(
        "--review-seed",
        type=int,
        default=None,
        help="Test-only fixed blinding seed; default is a private random run seed.",
    )
    return parser.parse_args(list(argv) if argv is not None else None)


def refuse_reason(args: argparse.Namespace) -> str | None:
    """Return a refusal message when the evaluation must not run live."""
    if args.prepare_review:
        if not str(args.baseline_artifact or "").strip():
            return "--prepare-review requires --baseline-artifact"
        return None
    if not args.dry_run and not args.i_approve_live_claude:
        return (
            "fast-chat regression requires --dry-run or --i-approve-live-claude"
        )
    if int(args.max_calls) < 1:
        return "--max-calls must be at least 1"
    if int(args.max_calls) > _HARD_CALL_CAP:
        return f"--max-calls cannot exceed {_HARD_CALL_CAP}"
    if args.i_approve_live_claude and not args.dry_run:
        if not str(os.environ.get("AGENTCORE_RUNTIME_ARN") or "").strip():
            return (
                "AGENTCORE_RUNTIME_ARN is not configured; live candidate "
                "execution refused"
            )
    return None


def load_cases(path: Path) -> list[dict[str, Any]]:
    """Load version-controlled behavioural cases. No network."""
    payload = json.loads(path.read_text(encoding="utf-8"))
    cases = payload.get("cases") if isinstance(payload, dict) else payload
    if not isinstance(cases, list) or not cases:
        raise ValueError("behaviour case dataset is empty")
    return [item for item in cases if isinstance(item, dict)]


def sha256_file(path: Path) -> str:
    """Return the SHA-256 of one fixture or artifact without logging its body."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_review_manifest(path: Path) -> dict[str, Any]:
    """Load the versioned review manifest and check its required shape."""
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("review manifest must be a JSON object")
    for key in ("manifest_version", "rubric_version", "presentation_policy", "source_qa_policy"):
        if not str(payload.get(key) or "").strip():
            raise ValueError(f"review manifest missing {key}")
    if not isinstance(payload.get("reviewer_count"), int) or payload["reviewer_count"] < 2:
        raise ValueError("review manifest requires at least two reviewers")
    holdouts = payload.get("holdout_case_ids")
    if not isinstance(holdouts, list) or not holdouts or len(set(holdouts)) != len(holdouts):
        raise ValueError("review manifest holdout_case_ids must be unique and nonempty")
    dimensions = payload.get("dimensions")
    if not isinstance(dimensions, list) or not dimensions:
        raise ValueError("review manifest dimensions must be nonempty")
    ids = [str(item.get("id") or "").strip() for item in dimensions if isinstance(item, dict)]
    if len(ids) != len(dimensions) or not all(ids) or len(set(ids)) != len(ids):
        raise ValueError("review manifest dimension ids must be unique and nonempty")
    if not isinstance(payload.get("hard_contracts"), list) or not payload["hard_contracts"]:
        raise ValueError("review manifest hard_contracts must be nonempty")
    return payload


def validate_review_manifest(
    manifest: dict[str, Any], cases: list[dict[str, Any]]
) -> None:
    """Require every frozen holdout id to exist in the current case set."""
    case_ids = {str(item.get("id") or "") for item in cases}
    missing = sorted(set(manifest["holdout_case_ids"]) - case_ids)
    if missing:
        raise ValueError(f"review manifest holdout ids missing from cases: {missing}")


def _review_option(row: dict[str, Any]) -> dict[str, Any]:
    """Return only the response fields a blinded reviewer needs."""
    text = str(row.get("response_text") or "").strip()
    if not text:
        raise ValueError("artifact result has no response_text")
    citations = [
        str(item.get("label") or item.get("source_id") or "").strip()
        if isinstance(item, dict)
        else str(item).strip()
        for item in row.get("citations") or []
    ]
    return {
        "text": text,
        "recommendation": row.get("recommendation"),
        "citations": [label for label in citations if label],
    }


def build_blinded_review_packet(
    baseline: dict[str, Any],
    candidate: dict[str, Any],
    *,
    manifest: dict[str, Any],
    cases: list[dict[str, Any]],
    manifest_sha256: str,
    seed: int | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build arm-blinded A/B pairs and a private blind key.

    The packet omits the seed and case ids so the arm order cannot be derived
    from repository code and the packet. Callers may pass a fixed seed only for
    deterministic tests; the CLI generates a private run seed by default.
    """
    if seed is None:
        seed = secrets.randbits(64)
    def rows(artifact: dict[str, Any]) -> dict[str, dict[str, Any]]:
        items = artifact.get("results") if isinstance(artifact, dict) else None
        if not isinstance(items, list) or not items:
            raise ValueError("artifact results must be a nonempty list")
        mapped = {}
        for item in items:
            if not isinstance(item, dict) or not str(item.get("id") or "").strip():
                raise ValueError("artifact result ids must be nonempty")
            case_id = str(item["id"]).strip()
            if case_id in mapped:
                raise ValueError("artifact result ids must be unique")
            mapped[case_id] = item
        return mapped

    baseline_rows = rows(baseline)
    candidate_rows = rows(candidate)
    if set(baseline_rows) != set(candidate_rows):
        missing = sorted(set(baseline_rows) - set(candidate_rows))
        extra = sorted(set(candidate_rows) - set(baseline_rows))
        raise ValueError(f"baseline/candidate ids differ; missing={missing} extra={extra}")
    case_by_id = {str(item.get("id")): item for item in cases}
    holdouts = set(manifest["holdout_case_ids"])
    pairs: list[dict[str, Any]] = []
    key: dict[str, Any] = {}
    for case_id in sorted(baseline_rows):
        digest = hashlib.sha256(f"{seed}:{case_id}".encode("utf-8")).digest()
        review_id = digest.hex()[:16]
        baseline_first = digest[0] % 2 == 0
        first = baseline_rows[case_id] if baseline_first else candidate_rows[case_id]
        second = candidate_rows[case_id] if baseline_first else baseline_rows[case_id]
        if case_id not in case_by_id:
            raise ValueError(f"artifact case id is not in the versioned fixture: {case_id}")
        case_meta = case_by_id[case_id]
        pairs.append({
            "review_id": review_id,
            "stage": case_meta.get("stage"),
            "holdout": case_id in holdouts,
            "student_message": case_meta.get("student_message"),
            "expected": case_meta.get("expected"),
            "history": list(case_meta.get("history") or []),
            "option_a": _review_option(first),
            "option_b": _review_option(second),
        })
        key[review_id] = {
            "case_id": case_id,
            "option_a": "baseline" if baseline_first else "candidate",
            "option_b": "candidate" if baseline_first else "baseline",
        }
    packet = {
        "event": "fast_chat_blinded_review_packet",
        "data_scope": "synthetic_only",
        "manifest_version": manifest["manifest_version"],
        "rubric_version": manifest["rubric_version"],
        "manifest_sha256": manifest_sha256,
        "instructions": (
            "Score each manifest dimension 0, 1, or 2 with a short reason. "
            "Do not infer which option is baseline or candidate. This packet "
            "contains synthetic fixture text, not redacted student PII."
        ),
        "pairs": pairs,
    }
    return packet, {"event": "fast_chat_blinded_review_key", "seed": seed, "key": key}


def dry_run_report(
    cases: list[dict[str, Any]],
    baseline_artifact: str,
    *,
    manifest: dict[str, Any] | None = None,
    dataset_path: str | None = None,
    manifest_path: str | None = None,
) -> dict[str, Any]:
    """Return a JSON-serialisable dry-run summary with no model output."""
    stages = sorted({str(item.get("stage") or "") for item in cases})
    report: dict[str, Any] = {
        "event": "fast_chat_regression_dry_run",
        "case_count": len(cases),
        "stages": stages,
        "dimensions": list(EVALUATION_DIMENSIONS),
        "critical_regressions": list(CRITICAL_REGRESSIONS),
        "baseline_artifact": baseline_artifact or None,
        "live_claude": False,
        "judge_model": False,
        "agentcore_publish": False,
        "note": (
            "Mock tests do not prove live model quality. Baseline ratings must "
            "be an explicit artifact; this dry run does not invent them."
        ),
    }
    if dataset_path:
        path = Path(dataset_path)
        if path.is_file():
            report["fixture_path"] = str(path)
            report["fixture_sha256"] = sha256_file(path)
    if manifest is not None:
        report["review_manifest"] = {
            "manifest_version": manifest["manifest_version"],
            "rubric_version": manifest["rubric_version"],
            "reviewer_count": manifest["reviewer_count"],
            "holdout_count": len(manifest["holdout_case_ids"]),
            "dimension_count": len(manifest["dimensions"]),
            "sha256": (
                sha256_file(Path(manifest_path))
                if manifest_path and Path(manifest_path).is_file()
                else None
            ),
        }
        report["offline_review"] = {
            "prepare": "--prepare-review --baseline-artifact PATH --output CANDIDATE_PATH",
            "scoring": "manual or recorded reviewer judgments; see FAST_CHAT_EVAL_REVIEW.md",
            "blinded": True,
            "scores_invented": False,
        }
    return report


def compare_baseline(
    candidate: dict[str, Any], baseline_artifact: str
) -> dict[str, Any]:
    """Compare candidate results to an explicit baseline file, or say unavailable.

    Args:
        candidate: Live or recorded candidate artifact.
        baseline_artifact: Path to a previously saved JSON file.

    Returns:
        Comparison metadata. Never invents historical responses.
    """
    path = Path(str(baseline_artifact or "").strip())
    if not str(baseline_artifact or "").strip() or not path.is_file():
        return {
            "baseline_comparison": "unavailable",
            "note": "baseline comparison unavailable",
        }
    try:
        baseline = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {
            "baseline_comparison": "unavailable",
            "note": "baseline comparison unavailable",
        }
    if not isinstance(baseline, dict):
        return {
            "baseline_comparison": "unavailable",
            "note": "baseline comparison unavailable",
        }
    candidate_ids = [item.get("id") for item in candidate.get("results") or [] if isinstance(item, dict)]
    baseline_ids = [item.get("id") for item in baseline.get("results") or [] if isinstance(item, dict)]
    return {
        "baseline_comparison": "present",
        "baseline_path": str(path),
        "candidate_case_count": len(candidate_ids),
        "baseline_case_count": len(baseline_ids),
        "shared_case_count": len(set(candidate_ids) & set(baseline_ids)),
        "note": (
            "Baseline file loaded. This helper does not score or judge quality."
        ),
    }


def run_live_candidates(
    cases: list[dict[str, Any]],
    *,
    max_calls: int,
    runtime_arn: str,
    region: str,
    qualifier: str,
) -> list[dict[str, Any]]:
    """Invoke the already-configured AgentCore runtime for fixture cases.

    Does not persist student data, publish AgentCore, or call a judge model.

    Args:
        cases: Versioned evaluation fixtures.
        max_calls: Inclusive call cap for this process.
        runtime_arn: Existing AgentCore runtime ARN.
        region: AgentCore AWS region.
        qualifier: Runtime qualifier, typically ``DEFAULT``.

    Returns:
        One result dict per attempted case.
    """
    from backend.agentcore_provider import AgentCoreCoachProvider
    from backend.domain import CoachRequest

    provider = AgentCoreCoachProvider(
        runtime_arn,
        region=region,
        qualifier=qualifier,
        timeout_seconds=110.0,
        max_retries=0,
    )
    results: list[dict[str, Any]] = []
    for case in cases[: max(0, int(max_calls))]:
        case_id = str(case.get("id") or "unknown")
        request = CoachRequest(
            thread_id=f"eval-{case_id}",
            student_message=str(case.get("student_message") or "Hello."),
            current_stage=str(case.get("stage") or "problem_identification"),
            response_detail="short",
        )
        try:
            result = provider.assess(request)
            results.append(
                {
                    "id": case_id,
                    "expected": case.get("expected"),
                    "status": "ok",
                    "specialist": result.specialist,
                    "recommendation": result.assessment.recommendation.value,
                    "response_text": result.response_text,
                    "dimensions": list(EVALUATION_DIMENSIONS),
                }
            )
        except Exception as error:
            results.append(
                {
                    "id": case_id,
                    "expected": case.get("expected"),
                    "status": "error",
                    "category": str(
                        getattr(error, "category", "") or type(error).__name__
                    ),
                    "dimensions": list(EVALUATION_DIMENSIONS),
                }
            )
    return results


def write_candidate_artifact(
    path: Path,
    *,
    cases: list[dict[str, Any]],
    results: list[dict[str, Any]],
    baseline_artifact: str,
    max_calls: int,
    provenance: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Write a versioned candidate JSON artifact and return it."""
    artifact = {
        "event": "fast_chat_regression_candidate",
        "version": "fast-chat-regression-v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "case_count": len(cases),
        "attempted_calls": len(results),
        "max_calls": int(max_calls),
        "dimensions": list(EVALUATION_DIMENSIONS),
        "critical_regressions": list(CRITICAL_REGRESSIONS),
        "judge_model": False,
        "agentcore_publish": False,
        "live_claude": True,
        "results": results,
    }
    if provenance is not None:
        artifact["run"] = provenance
    artifact.update(compare_baseline(artifact, baseline_artifact))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(artifact, indent=2) + "\n", encoding="utf-8")
    return artifact


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write one deterministic JSON artifact without inventing absent fields."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def main(argv: Sequence[str] | None = None) -> int:
    """Run the safe default CLI. Live Claude is refused without the flag."""
    args = parse_args(argv)
    refused = refuse_reason(args)
    if refused:
        print(refused, file=sys.stderr)
        return 2
    manifest_path = Path(args.manifest)
    manifest = load_review_manifest(manifest_path)
    cases = load_cases(Path(args.cases))
    validate_review_manifest(manifest, cases)

    if args.prepare_review:
        try:
            baseline = json.loads(Path(args.baseline_artifact).read_text(encoding="utf-8"))
            candidate = json.loads(Path(args.output).read_text(encoding="utf-8"))
            packet, blind_key = build_blinded_review_packet(
                baseline,
                candidate,
                manifest=manifest,
                cases=cases,
                manifest_sha256=sha256_file(manifest_path),
                seed=args.review_seed,
            )
            packet_path = Path(args.review_output)
            key_path = packet_path.with_name(f"{packet_path.stem}.key.json")
            _write_json(packet_path, packet)
            _write_json(key_path, blind_key)
        except (OSError, json.JSONDecodeError, ValueError) as error:
            print(f"review packet refused: {error}", file=sys.stderr)
            return 2
        print(
            json.dumps(
                {
                    "event": "fast_chat_blinded_review_packet_written",
                    "packet": str(packet_path),
                    "key": str(key_path),
                    "pairs": len(packet["pairs"]),
                    "holdouts": sum(1 for pair in packet["pairs"] if pair["holdout"]),
                    "manifest_version": manifest["manifest_version"],
                    "rubric_version": manifest["rubric_version"],
                },
                indent=2,
            )
        )
        return 0

    if args.dry_run:
        print(
            json.dumps(
                dry_run_report(
                    cases,
                    args.baseline_artifact,
                    manifest=manifest,
                    dataset_path=args.cases,
                    manifest_path=args.manifest,
                ),
                indent=2,
            )
        )
        return 0
    from backend.settings import settings

    results = run_live_candidates(
        cases,
        max_calls=int(args.max_calls),
        runtime_arn=str(os.environ.get("AGENTCORE_RUNTIME_ARN") or "").strip(),
        region=str(settings.aws_region or "us-west-2"),
        qualifier=str(settings.agentcore_qualifier or "DEFAULT"),
    )
    provenance = {
        "architecture": "agentcore",
        "provider_api": "InvokeAgentRuntime",
        "model_provider": str(settings.agentcore_model_provider or ""),
        "model_id": str(settings.coaching_model_id or settings.agentcore_model_id or ""),
        "region": str(settings.aws_region or ""),
        "runtime_qualifier": str(settings.agentcore_qualifier or ""),
        "fixture_path": str(Path(args.cases)),
        "fixture_sha256": sha256_file(Path(args.cases)),
        "manifest_path": str(manifest_path),
        "manifest_sha256": sha256_file(manifest_path),
        "rubric_version": manifest["rubric_version"],
        "timing_boundary": (
            "provider.assess direct request completion; excludes browser stream, "
            "retrieval, queue, and durable save"
        ),
    }
    artifact = write_candidate_artifact(
        Path(args.output),
        cases=cases,
        results=results,
        baseline_artifact=args.baseline_artifact,
        max_calls=int(args.max_calls),
        provenance=provenance,
    )
    print(json.dumps(artifact, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
