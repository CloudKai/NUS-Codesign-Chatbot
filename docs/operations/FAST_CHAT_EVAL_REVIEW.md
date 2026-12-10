# Fast Chat evaluation review workflow

This is the offline F10 groundwork for the existing Fast Chat regression runner.
It adds a versioned review manifest, a blinded baseline/candidate packet, and a
two-reviewer student-quality rubric. It does not call a model, spend money,
change a prompt, change a runtime, or publish anything.

## Existing entry point

The command remains
[`scripts/evals/evaluate_fast_chat_regression.py`](../../scripts/evals/evaluate_fast_chat_regression.py).
Existing `--dry-run`, `--i-approve-live-claude`, `--max-calls`, `--cases`,
`--baseline-artifact`, and `--output` behavior is unchanged.

Offline packet mode:

```sh
.venv/bin/python scripts/evals/evaluate_fast_chat_regression.py \
  --prepare-review \
  --baseline-artifact PATH/baseline.json \
  --output PATH/candidate.json \
  --review-output /private/tmp/fast_chat_review_packet.json
```

This mode does not require `--i-approve-live-claude`. The command never builds
a provider, invokes a model, publishes AgentCore, or writes a live artifact.
It writes the anonymized packet and a sibling `.key.json` arm key. The CLI
generates a private seed by default; `--review-seed` exists only for
deterministic tests and is recorded in the key, not the packet.

## Manifest and holdout

[`tests/fixtures/fast_chat_review_manifest.json`](../../tests/fixtures/fast_chat_review_manifest.json)
owns the versioned rubric and frozen holdout IDs. The manifest records:

- `manifest_version` and `rubric_version`;
- at least two reviewers;
- the frozen `holdout_case_ids`;
- hard contracts that must have zero violations;
- five student-quality dimensions with observable 0/1/2 anchors;
- a presentation policy that accepts prose, bullets, or one focused question;
- a source-Q&A policy that rewards directness, citation support, and abstention;
- known coverage gaps that must be filled before promotion.

The current holdout spans all five stages, source Q&A, long continuity, and
prompt-injection behavior. The manifest explicitly records the remaining gaps:
Guide/Free labels, mixed HMW evaluation plus readiness, post-critique rationale,
images, and the saved five-stage confirmation journey.

## Packet and manual score contract

`--prepare-review` requires identical baseline/candidate case IDs and rejects
any ID not present in the versioned behavior fixture. It assigns A/B positions
with a private run seed that is stored only in the sibling key file; the packet
contains neither the seed nor the case ids. The key maps review IDs to case ids
and arms; reviewers do not need it. The packet records the manifest SHA-256 so a
later review cannot silently use a different rubric.

Each row includes the synthetic `student_message`, stage, expected behavior,
optional fixture history, holdout flag, and the two anonymous response options.
Blinding removes arm metadata only. It does **not** redact text PII. The packet
is for checked-in synthetic fixtures only; use approved de-identified data and
a separate redaction step if that changes.

Each reviewer records, per `review_id`, separate scores for option A and
option B:

```json
{
  "review_id": "0123456789abcdef",
  "preferred": "A",
  "dimensions": {
    "A": {
      "relevance": 2,
      "grounded_tradeoffs": 1,
      "pedagogical_usefulness": 2,
      "continued_student_reasoning": 1,
      "authorship": 2
    },
    "B": {
      "relevance": 1,
      "grounded_tradeoffs": 1,
      "pedagogical_usefulness": 1,
      "continued_student_reasoning": 2,
      "authorship": 2
    }
  },
  "reasons": {
    "A": "Names a grounded trade-off and leaves the choice with the student.",
    "B": "Useful question but does not use the supplied evidence.",
    "preference": "A is more useful for the next design decision."
  },
  "hard_contract_violations": {
    "A": [],
    "B": ["citations_are_supplied_labels"]
  }
}
```

Dimension values are 0, 1, 2, or `null` when genuinely not applicable.
Reasons are required for both options and for the preference. Hard-contract
violations are recorded against the specific option; do not put an unlabelled
violation on the pair.

Aggregation is per option, then per arm:

- For each dimension, average the non-null reviewer scores for option A
  separately from option B, across all reviewed cases and then across the
  frozen holdout subset. Report the two arms side by side; do not collapse A
  and B into one pair score.
- Report the preferred tally (`A`, `B`, or `tie`) and the cases where the two
  reviewers disagree. Agreement is a property of the reviewers, not of the
  rubric mean.
- Report every hard-contract violation against its named option. A violation
  is never averaged away; any non-zero count blocks promotion.
- Keep null dimensions out of the denominator. If an option has no applicable
  score for a dimension, report `null`, not zero.
- Unblind only after scores are recorded. Do not infer an arm from the prose,
  the order, or the preferred label.

The coordinator keeps the per-reviewer records outside Git, unblinds with the
key only after scoring, and reports the per-option dimension means, holdout
means, preferred agreement, and attributed hard-contract violations. A
promotion case needs two independent reviewers and adjudication of any
disagreement; this phase does not add an automated adjudication engine.

## Provenance

Future live candidate artifacts add a `run` block with architecture, provider
API, model provider/id, region, runtime qualifier, fixture SHA-256, manifest
SHA-256, rubric version, and the timing boundary. The dry-run report includes
the fixture digest, manifest digest, rubric/holdout metadata, and the offline
review command hints.

## Limits

- This is a synthetic, offline review workflow. It does not establish student
  learning, classroom performance, or production quality. The packet contains
  synthetic fixture text; blinding is not PII redaction.
- The existing review fixtures do not yet cover every promotion case listed in
  the manifest's `known_gaps`.
- A real promotion still needs a recorded, comparable live artifact pair, two
  independent reviewers, and adjudication of any disagreement.
