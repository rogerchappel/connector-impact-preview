# connector-impact-preview

Requires Node.js 22, 23, or 24. All supported release lines are exercised by CI.

Turn a proposed connector action into a local, reviewable impact summary before asking for approval.

## Quickstart

```bash
npm ci
npm run build
node dist/src/cli.js --help
node dist/src/cli.js preview fixtures/crm-update.yaml --format markdown
```

JSON output is available for approval packets or audit evidence:

```bash
node dist/src/cli.js preview fixtures/github-comment.json --format json --out tmp/impact.json
```

SARIF output reports each changed field as a result, with a source location and
severity mapped from the overall impact (`low` → `note`, `medium` → `warning`,
`high` → `error`):

```bash
node dist/src/cli.js preview fixtures/crm-update.yaml --format sarif --out tmp/impact.sarif
```

## Manifest Shape

```yaml
connector: crm
action: update_contact
target:
  type: contact
  id: c_123
payload:
  stage: qualified
before:
  stage: lead
after:
  stage: qualified
evidence:
  - "Call notes mention budget and project owner."
rollback:
  - "Set stage back to lead if rejected."
```

`connector` and `action` are non-empty strings. `target` is a non-empty string,
a non-empty array of non-empty strings, or an object with at least one property.
`payload`, `before`, and `after`
are optional objects. `evidence` and `rollback` are optional arrays of non-empty
strings; use an empty array when there are no notes. Malformed fields are
rejected instead of being coerced or discarded.

When a field appears in both `payload` and `after`, `payload` is the proposed
value used by `changedFields` and impact classification. Matching values are
reported once. If they disagree, the preview still shows the payload proposal
and adds a field-specific warning that the `after` snapshot is inconsistent.
Consequently, an `after` value equal to `before` cannot hide a different value
proposed by `payload`, and unchanged resolved values are not reported as
changes.

Action classification accepts verb names written with snake case, kebab case,
spaces, or camel case (for example, `update_contact`, `update-contact`,
`update contact`, and `updateContact`). Common writes including `upsert` and
`publish` produce a medium-impact warning when both `payload` and `after` are
omitted. Destructive verbs including `purge` produce a high-impact warning.
Named targets such as `team alpha` remain narrow, while `team` and genuinely
broad forms such as `all teams` are high impact.

The exported `previewManifest(manifest)` API returns an `ImpactPreview` whose
`redactedPayload` and `changedFields` values are already safe to inspect before
rendering. Secret-like keys are redacted recursively inside nested objects and
arrays in both the `before` and `after` values of every changed field.

The CLI grammar is:

```text
connector-impact preview <manifest.json|yaml> [--format markdown|json|sarif] [--out file]
connector-impact --help
connector-impact -h
connector-impact help
```

Help forms must be used on their own. The CLI exits nonzero with a concise
error for combined help and preview arguments, extra positional arguments,
unknown long or short options, unsupported formats, or options missing their
values. A flag is never accepted as an option value. Invalid commands are
fully parsed before a manifest is loaded or an output file is written.

The `--out` path must resolve to a different path than the input manifest.
Direct and normalized path collisions exit nonzero without changing the
manifest or creating a preview artifact. Missing parent directories in an
otherwise valid output path are created automatically.

Markdown output keeps manifest-controlled text on one line and escapes Markdown
punctuation so values cannot introduce headings, lists, links, emphasis, or code
spans. The structured payload uses a code fence longer than any backtick run in
the payload, so payload values cannot close or create a fence. JSON output
preserves the original string values (subject to secret redaction).

## What It Reports

- connector and action
- target summary
- low, medium, or high impact
- changed fields
- redacted payload
- evidence and rollback notes
- warnings for broad targets, destructive actions, writes without payload/after data, missing evidence, and missing rollback notes

## Verification

Run the repository's release verification gate before proposing a release:

```bash
npm run release:check
```

This gate checks the supported Node.js version, runs the validation suite, and
smokes the built package and its packed contents. It includes the focused checks
in `npm run validate` (type-check, tests, CLI smoke, and fixture preview). CI
runs this same gate for pull requests and pushes to `main`.

For a local package-content preview, `npm pack --dry-run` is optional; the
release gate already checks package contents without publishing anything.

## Safety Notes

This tool is local-first and non-executing. It never calls connector APIs and never performs the proposed action. Secret-like keys such as `token`, `password`, `apiKey`, `authorization`, and `credential` are redacted by the preview API and from rendered output, including keys nested inside changed-field values, target objects, and arrays.

## Limitations

- Risk scoring is intentionally conservative and deterministic.
- Manifests are not executable plans.
- Organization-specific policy enforcement is out of scope for V1.
