import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { loadManifest, loadManifestWithProfile, previewManifest, renderJson, renderMarkdown, renderSarif } from "../src/index.js";

const fixture = (name: string): string => new URL(`fixtures/${name}`, `file://${process.cwd()}/`).pathname;

describe("connector impact preview", () => {
  it("renders SARIF results with locations and impact severities", () => {
    const preview = previewManifest({
      connector: "crm", action: "update_contact", target: "contact-1",
      before: { stage: "lead", name: "Ada" }, after: { stage: "qualified", name: "Ada" },
      evidence: ["ticket-1"], rollback: ["restore lead"]
    });
    const sarif = JSON.parse(renderSarif(preview));
    assert.equal(sarif.version, "2.1.0");
    assert.equal(sarif.runs[0].results.length, 1);
    assert.equal(sarif.runs[0].results[0].level, "note");
    assert.equal(sarif.runs[0].results[0].message.text.includes("stage"), true);
    assert.deepEqual(sarif.runs[0].results[0].locations[0].physicalLocation.region, { startLine: 1, startColumn: 1 });
    const high = previewManifest({ connector: "crm", action: "delete_contact", target: "all contacts", before: { id: "c1" }, after: { id: null } });
    assert.equal(JSON.parse(renderSarif(high)).runs[0].results[0].level, "error");
  });

  it("loads yaml manifests and classifies narrow updates as low impact", async () => {
    const manifest = await loadManifest(fixture("crm-update.yaml"));
    const preview = previewManifest(manifest);
    assert.equal(preview.connector, "crm");
    assert.equal(preview.impact, "low");
    assert.deepEqual(preview.changedFields.map((change) => change.field), ["apiKey", "stage"]);
  });

  it("classifies broad destructive actions as high impact", async () => {
    const manifest = await loadManifest(fixture("workspace-delete.yaml"));
    const preview = previewManifest(manifest);
    assert.equal(preview.impact, "high");
    assert.ok(preview.warnings.includes("destructive action"));
    assert.ok(preview.warnings.includes("broad target"));
    assert.ok(preview.warnings.includes("missing rollback notes"));
  });

  it("distinguishes named channels from broad channel targets", () => {
    const base = {
      connector: "slack",
      action: "update_topic",
      payload: { topic: "maintenance" },
      evidence: ["ticket-123"],
      rollback: ["restore prior topic"]
    };

    const narrow = previewManifest({ ...base, target: "channel #ops" });
    assert.equal(narrow.impact, "low");
    assert.ok(!narrow.warnings.includes("broad target"));

    for (const target of ["global channel settings", "all channels"]) {
      const broad = previewManifest({ ...base, target });
      assert.equal(broad.impact, "high");
      assert.ok(broad.warnings.includes("broad target"));
    }
  });

  it("elevates write actions with no payload or after even when evidence and rollback exist", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      evidence: ["Confirmed request"],
      rollback: ["Restore the previous contact"]
    });

    assert.equal(preview.impact, "medium");
    assert.deepEqual(preview.changedFields, []);
    assert.ok(preview.warnings.includes("write action without payload or after snapshot"));
  });

  it("warns when a loaded write action omits both payload and after", async () => {
    const manifest = await loadManifest(fixture("missing-write-data.yaml"));
    const preview = previewManifest(manifest);

    assert.equal(manifest.payload, undefined);
    assert.equal(manifest.after, undefined);
    assert.equal(preview.impact, "medium");
    assert.deepEqual(preview.changedFields, []);
    assert.ok(preview.warnings.includes("write action without payload or after snapshot"));
  });

  for (const action of ["update_contact", "update-contact", "update contact", "updateContact"]) {
    it(`recognizes ${action} as a write action`, () => {
      const preview = previewManifest({
        connector: "crm",
        action,
        target: "contact-1",
        evidence: ["Confirmed request"],
        rollback: ["Restore the previous contact"]
      });

      assert.equal(preview.impact, "medium");
      assert.ok(preview.warnings.includes("write action without payload or after snapshot"));
    });
  }

  for (const action of [
    "upsert_contact",
    "upsert-contact",
    "upsert contact",
    "upsertContact",
    "publish_message",
    "publish-message",
    "publish message",
    "publishMessage"
  ]) {
    it(`recognizes ${action} as a write action`, () => {
      const preview = previewManifest({
        connector: "crm",
        action,
        target: "contact-1",
        evidence: ["Confirmed request"],
        rollback: ["Restore the previous state"]
      });

      assert.equal(preview.impact, "medium");
      assert.ok(preview.warnings.includes("write action without payload or after snapshot"));
    });
  }

  for (const action of ["delete_contact", "delete-contact", "delete contact", "deleteContact"]) {
    it(`recognizes ${action} as a destructive action`, () => {
      const preview = previewManifest({
        connector: "crm",
        action,
        target: "contact-1",
        evidence: ["Confirmed request"],
        rollback: ["Restore the deleted contact"]
      });

      assert.equal(preview.impact, "high");
      assert.ok(preview.warnings.includes("destructive action"));
    });
  }

  for (const action of ["purge_records", "purge-records", "purge records", "purgeRecords"]) {
    it(`recognizes ${action} as a destructive action`, () => {
      const preview = previewManifest({
        connector: "crm",
        action,
        target: "records-2026",
        evidence: ["Confirmed request"],
        rollback: ["Restore the purged records"]
      });

      assert.equal(preview.impact, "high");
      assert.ok(preview.warnings.includes("destructive action"));
    });
  }

  it("distinguishes named teams from genuinely broad team targets", () => {
    const base = {
      connector: "directory",
      action: "update_members",
      payload: { status: "active" },
      evidence: ["Confirmed request"],
      rollback: ["Restore the previous membership"]
    };

    const narrow = previewManifest({ ...base, target: "team alpha" });
    assert.equal(narrow.impact, "low");
    assert.ok(!narrow.warnings.includes("broad target"));

    for (const target of ["all teams", "team"]) {
      const broad = previewManifest({ ...base, target });
      assert.equal(broad.impact, "high");
      assert.ok(broad.warnings.includes("broad target"));
    }
  });

  it("distinguishes explicitly empty payload and after from omitted fields", async () => {
    const manifest = await loadManifest(fixture("empty-write-data.yaml"));
    const preview = previewManifest(manifest);

    assert.deepEqual(manifest.payload, {});
    assert.deepEqual(manifest.after, {});
    assert.equal(preview.impact, "low");
    assert.deepEqual(preview.changedFields, []);
    assert.ok(!preview.warnings.includes("write action without payload or after snapshot"));
  });

  it("compares nested object values independently of property order", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update_contact",
      target: "contact-1",
      before: { profile: { name: "Ada", preferences: { locale: "en", theme: "dark" } } },
      after: { profile: { preferences: { theme: "dark", locale: "en" }, name: "Ada" } },
      evidence: ["Confirmed request"],
      rollback: ["Restore the previous profile"]
    });

    assert.deepEqual(preview.changedFields, []);
  });

  it("uses one consistent value when payload and after agree", () => {
    const preview = previewManifest({
      connector: "crm", action: "update_contact", target: "contact-1",
      before: { stage: "lead" }, after: { stage: "qualified" }, payload: { stage: "qualified" },
      evidence: ["Confirmed request"], rollback: ["Restore lead"]
    });

    assert.deepEqual(preview.changedFields, [{ field: "stage", before: "lead", after: "qualified" }]);
    assert.deepEqual(preview.warnings, []);
    assert.equal(preview.impact, "low");
  });

  it("uses payload as the proposed value and warns when after disagrees", () => {
    const preview = previewManifest({
      connector: "crm", action: "update_contact", target: "contact-1",
      before: { stage: "lead" }, after: { stage: "customer" }, payload: { stage: "qualified" },
      evidence: ["Confirmed request"], rollback: ["Restore lead"]
    });

    assert.deepEqual(preview.changedFields, [{ field: "stage", before: "lead", after: "qualified" }]);
    assert.ok(preview.warnings.includes('after snapshot disagrees with payload for field "stage"; preview uses payload value'));
    assert.equal(preview.impact, "low");
  });

  it("does not report an unchanged after value when payload proposes a change", () => {
    const preview = previewManifest({
      connector: "crm", action: "update_contact", target: "contact-1",
      before: { stage: "lead" }, after: { stage: "lead" }, payload: { stage: "qualified" },
      evidence: ["Confirmed request"], rollback: ["Restore lead"]
    });

    assert.deepEqual(preview.changedFields, [{ field: "stage", before: "lead", after: "qualified" }]);
    assert.ok(preview.warnings.some((warning) => warning.includes('field "stage"')));
  });

  it("ignores inherited property names in payload and after snapshots", () => {
    const payload = Object.assign(Object.create({ toString: "inherited" }), { name: "Ada" });
    const after = Object.assign(Object.create({ constructor: "inherited" }), { name: "Ada" });
    const preview = previewManifest({
      connector: "crm", action: "update_contact", target: "contact-1",
      before: {}, after, payload,
      evidence: ["Confirmed request"], rollback: ["Restore prior contact"]
    });

    assert.deepEqual(preview.changedFields, [{ field: "name", before: undefined, after: "Ada" }]);
    assert.deepEqual(preview.warnings, []);
  });

  it("uses own payload fields rather than inherited names when choosing proposed values", () => {
    const payload = Object.create({ stage: "inherited" }) as Record<string, unknown>;
    const preview = previewManifest({
      connector: "crm", action: "update_contact", target: "contact-1",
      before: { stage: "lead" }, after: { stage: "qualified" }, payload,
      evidence: ["Confirmed request"], rollback: ["Restore lead"]
    });

    assert.deepEqual(preview.changedFields, [{ field: "stage", before: "lead", after: "qualified" }]);
    assert.deepEqual(preview.warnings, []);
  });

  it("detects genuine nested changes and array reordering", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update_contact",
      target: "contact-1",
      before: {
        profile: { name: "Ada", preferences: { locale: "en" } },
        roles: ["admin", "editor"]
      },
      after: {
        profile: { name: "Ada", preferences: { locale: "fr" } },
        roles: ["editor", "admin"]
      },
      evidence: ["Confirmed request"],
      rollback: ["Restore the previous profile"]
    });

    assert.deepEqual(preview.changedFields.map((change) => change.field), ["profile", "roles"]);
  });

  it("warns when more than three fields change", () => {
    const base = {
      connector: "crm",
      action: "update_contact",
      target: "contact-1",
      before: { a: 0, b: 0, c: 0, d: 0 },
      evidence: ["Confirmed request"],
      rollback: ["Restore the previous contact"]
    };

    const three = previewManifest({ ...base, after: { a: 1, b: 1, c: 1, d: 0 } });
    assert.equal(three.impact, "low");
    assert.ok(!three.warnings.includes("many changed fields"));

    const four = previewManifest({ ...base, after: { a: 1, b: 1, c: 1, d: 1 } });
    assert.equal(four.impact, "medium");
    assert.ok(four.warnings.includes("many changed fields"));
  });

  it("redacts recognizable credential strings in ordinary fields and arrays", () => {
    const token = "ghp_" + "a".repeat(36);
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      payload: { note: `using ${token}`, entries: [token, { message: `Bearer ${token}` }] }
    });
    const json = renderJson(preview);
    assert.doesNotMatch(json, new RegExp(token));
    assert.match(json, /\[REDACTED\]/);
    assert.equal(preview.redactedPayload.note, "using [REDACTED]");
    assert.deepEqual(preview.redactedPayload.entries, ["[REDACTED]", { message: "Bearer [REDACTED]" }]);
  });

  it("redacts AWS access-key-shaped values in rendered previews", () => {
    const accessKey = "AKIA" + "ABCDEFGHIJKLMNOP";
    const preview = previewManifest({
      connector: "crm", action: "update", target: "contact-1",
      payload: { note: `key ${accessKey}`, nested: [accessKey, { value: accessKey }] }
    });
    const rendered = renderJson(preview);
    assert.doesNotMatch(rendered, new RegExp(accessKey));
    assert.equal(preview.redactedPayload.note, "key [REDACTED]");
    assert.deepEqual(preview.redactedPayload.nested, ["[REDACTED]", { value: "[REDACTED]" }]);
  });

  it("redacts every documented secret-like key in nested objects and arrays", () => {
    const secretKeys = ["token", "password", "apiKey", "authorization", "credential"];
    const nested = Object.fromEntries(secretKeys.map((key) => [key, `synthetic_${key}`]));
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      payload: { nested: [nested] }
    });

    for (const key of secretKeys) {
      assert.equal((preview.redactedPayload.nested as Record<string, unknown>[])[0][key], "[REDACTED]");
      assert.ok(!JSON.stringify(preview).includes(`synthetic_${key}`));
    }
  });

  it("redacts secret-like keys in json output", async () => {
    const manifest = await loadManifest(fixture("github-comment.json"));
    const preview = previewManifest(manifest);
    const rendered = renderJson(preview);
    assert.match(rendered, /\[REDACTED\]/);
    assert.doesNotMatch(rendered, /ghp_secret/);
  });

  it("redacts punctuation and case variants recursively while preserving ordinary keys in both renderers", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      payload: {
        Api_Key: "synthetic_api_key",
        "api-key.value": "synthetic_dotted_key",
        AUTHORIZATION: "synthetic_authorization",
        ordinary_key: "keep-this-key",
        profile: [{ PassWord: "synthetic_password", displayName: "Keep Name" }]
      }
    });

    for (const rendered of [renderJson(preview), renderMarkdown(preview)]) {
      assert.match(rendered, /\[REDACTED\]/);
      assert.match(rendered, /keep-this-key/);
      assert.match(rendered, /Keep Name/);
      assert.doesNotMatch(rendered, /synthetic_(api_key|dotted_key|authorization|password)/);
    }
  });

  it("recursively redacts changed-field values before rendering", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      before: {
        profile: {
          name: "Before Name",
          apiKey: "synthetic_before_key",
          channels: [{ label: "primary", authorization: "synthetic_before_authorization" }]
        }
      },
      after: {
        profile: {
          name: "After Name",
          apiKey: "synthetic_after_key",
          channels: [{ label: "primary", authorization: "synthetic_after_authorization" }]
        }
      },
      payload: {
        contacts: [{ email: "person@example.com", credential: "synthetic_payload_credential" }]
      }
    });

    assert.deepEqual(preview.changedFields, [
      {
        field: "contacts",
        before: undefined,
        after: [{ email: "person@example.com", credential: "[REDACTED]" }]
      },
      {
        field: "profile",
        before: {
          name: "Before Name",
          apiKey: "[REDACTED]",
          channels: [{ label: "primary", authorization: "[REDACTED]" }]
        },
        after: {
          name: "After Name",
          apiKey: "[REDACTED]",
          channels: [{ label: "primary", authorization: "[REDACTED]" }]
        }
      }
    ]);
    assert.doesNotMatch(JSON.stringify(preview.changedFields), /synthetic_(before|after|payload)/);
  });

  it("redacts nested secret-like keys from target summaries in every renderer", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: {
        type: "contact",
        apiKey: "synthetic_target_key",
        routing: {
          authorization: "synthetic_nested_authorization",
          regions: ["apac", { credential: "synthetic_array_credential", scope: "team" }]
        }
      },
      payload: { stage: "qualified" },
      evidence: ["Synthetic fixture"],
      rollback: ["Restore the prior stage"]
    });

    assert.equal(
      preview.targetSummary,
      'type=contact, apiKey=[REDACTED], routing={"authorization":"[REDACTED]","regions":["apac",{"credential":"[REDACTED]","scope":"team"}]}'
    );
    assert.equal(preview.impact, "high");
    assert.ok(preview.warnings.includes("broad target"));

    for (const rendered of [renderMarkdown(preview), renderJson(preview)]) {
      assert.match(rendered, /\[REDACTED\]/);
      assert.doesNotMatch(rendered, /synthetic_target_key|synthetic_nested_authorization|synthetic_array_credential/);
    }
  });

  it("renders nested object target values as deterministic readable JSON", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: { team: "alpha", filter: { region: "west", active: true } },
      payload: { stage: "qualified" },
      evidence: ["Synthetic fixture"],
      rollback: ["Restore the prior stage"]
    });

    assert.equal(preview.targetSummary, 'team=alpha, filter={"region":"west","active":true}');
    assert.match(renderMarkdown(preview), /filter=\\\{"region":"west","active":true\\\}/);
    assert.equal(renderJson(preview).includes('[object Object]'), false);
  });

  it("renders markdown approval evidence", async () => {
    const manifest = await loadManifest(fixture("slack-message.yaml"));
    const markdown = renderMarkdown(previewManifest(manifest));
    assert.match(markdown, /Connector Impact Preview/);
    assert.match(markdown, /Execution: `out-of-scope`/);
    assert.match(markdown, /\[REDACTED\]/);
  });

  it("keeps manifest-controlled markdown inside the preview hierarchy", () => {
    const injected = "line`\n## Injected\n- item *bold* [link](url)";
    const preview = previewManifest({
      connector: injected,
      action: injected,
      target: injected,
      before: { [injected]: injected },
      after: { [injected]: `${injected} changed` },
      payload: { note: "```\n## Payload heading" },
      evidence: [injected],
      rollback: [injected]
    });
    preview.warnings.push(injected);

    const markdown = renderMarkdown(preview);

    assert.equal(markdown.match(/^## /gm)?.length, 5);
    assert.equal(markdown.match(/^```/gm)?.length, 2);
    assert.doesNotMatch(markdown, /^## Injected$/m);
    assert.doesNotMatch(markdown, /^- item/m);
    assert.match(markdown, /line\\` \\#\\# Injected \\- item \\\*bold\\\*/);
  });

  it("uses a payload fence longer than manifest-controlled backtick runs", () => {
    const preview = previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      payload: {
        body: "Example uses ``` fenced code",
        nested: { token: "synthetic_secret" }
      }
    });

    const markdown = renderMarkdown(preview);

    assert.match(markdown, /^````json$/m);
    assert.equal(markdown.match(/^````$/gm)?.length, 1);
    assert.doesNotMatch(markdown, /^```(?:[^`]|$)/gm);
    assert.match(markdown, /Example uses ``` fenced code/);
    assert.match(markdown, /\[REDACTED\]/);
    assert.doesNotMatch(markdown, /synthetic_secret/);
  });

  it("does not normalize JSON output", () => {
    const connector = "crm`\n## Kept in JSON";
    const json = renderJson(previewManifest({
      connector,
      action: "update",
      target: "contact-1"
    }));

    assert.equal(JSON.parse(json).connector, connector);
  });

  it("preserves payload fence delimiters in redacted JSON output", () => {
    const body = "Example uses ``` fenced code";
    const json = renderJson(previewManifest({
      connector: "crm",
      action: "update",
      target: "contact-1",
      payload: { body, password: "synthetic_secret" }
    }));

    const rendered = JSON.parse(json);
    assert.equal(rendered.redactedPayload.body, body);
    assert.equal(rendered.redactedPayload.password, "[REDACTED]");
  });

  for (const [field, value, shape] of [
    ["payload", "not-an-object", "object"],
    ["before", ["not", "an", "object"], "object"],
    ["after", null, "object"],
    ["evidence", "not-an-array", "array"],
    ["rollback", { step: "undo" }, "array"]
  ] as const) {
    it(`rejects malformed ${field}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "connector-impact-manifest-"));
      const path = join(directory, `${field}.json`);
      await writeFile(path, JSON.stringify({
        connector: "crm",
        action: "update",
        target: "c1",
        [field]: value
      }));

      await assert.rejects(loadManifest(path), new Error(`Manifest field "${field}" must be an ${shape}`));
    });
  }

  for (const [field, value, message] of [
    ["connector", {}, 'Manifest field "connector" must be a non-empty string'],
    ["connector", "", 'Manifest field "connector" must be a non-empty string'],
    ["connector", "   ", 'Manifest field "connector" must be a non-empty string'],
    ["action", [], 'Manifest field "action" must be a non-empty string'],
    ["action", null, 'Manifest field "action" must be a non-empty string'],
    ["action", "\t", 'Manifest field "action" must be a non-empty string'],
    ["target", 42, 'Manifest field "target" must be a non-empty string, an array of non-empty strings, or an object'],
    ["target", false, 'Manifest field "target" must be a non-empty string, an array of non-empty strings, or an object'],
    ["target", "", 'Manifest field "target" must be a non-empty string'],
    ["target", " \n ", 'Manifest field "target" must be a non-empty string'],
    ["target", [], 'Manifest field "target" must contain at least one target'],
    ["target", {}, 'Manifest field "target" must contain at least one target property'],
    ["target", ["c1", 2], 'Manifest field "target[1]" must be a non-empty string'],
    ["target", [""], 'Manifest field "target[0]" must be a non-empty string'],
    ["evidence", [null], 'Manifest field "evidence[0]" must be a non-empty string'],
    ["evidence", [true], 'Manifest field "evidence[0]" must be a non-empty string'],
    ["evidence", ["  "], 'Manifest field "evidence[0]" must be a non-empty string'],
    ["rollback", [{}], 'Manifest field "rollback[0]" must be a non-empty string'],
    ["rollback", [""], 'Manifest field "rollback[0]" must be a non-empty string'],
    ["rollback", ["\t"], 'Manifest field "rollback[0]" must be a non-empty string']
  ] as const) {
    it(`rejects invalid ${field} value ${JSON.stringify(value)}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "connector-impact-manifest-"));
      const path = join(directory, `${field}.json`);
      await writeFile(path, JSON.stringify({
        connector: "crm",
        action: "update",
        target: "c1",
        [field]: value
      }));

      await assert.rejects(loadManifest(path), new Error(message));
    });
  }
});

  it("rejects non-object manifest roots from JSON and YAML fixtures", async () => {
    for (const [name, contents] of [
      ["root.json", '["not", "a manifest"]'],
      ["root.yaml", "- not\n- a manifest\n"]
    ]) {
      const directory = await mkdtemp(join(tmpdir(), "connector-impact-root-"));
      const path = join(directory, name);
      await writeFile(path, contents);
      await assert.rejects(loadManifest(path), new Error("Manifest must be an object"));
    }
  });

  it("accepts representative valid JSON and YAML manifest fixtures", async () => {
    for (const name of ["github-comment.json", "crm-update.yaml"]) {
      const manifest = await loadManifest(fixture(name));
      assert.equal(manifest.connector.length > 0, true);
      assert.equal(manifest.action.length > 0, true);
      assert.ok(manifest.target);
    }
  });

describe("opt-in schema profiles", () => {
  it("enforces family requirements only for matching connectors", async () => {
    const file = fixture("github-comment.json");
    const profile = { connectors: ["github"], requiredFields: ["after"] } as const;
    await assert.rejects(loadManifestWithProfile(file, profile), /requires field "after"/);
    assert.equal((await loadManifestWithProfile(file, { connectors: ["other"], requiredFields: ["after"] } )).connector, "github");
    assert.equal((await loadManifest(file)).connector, "github");
  });

  it("rejects malformed profile contracts", async () => {
    const file = fixture("crm-update.yaml");
    for (const profile of [
      { connectors: [], requiredFields: ["evidence"] },
      { connectors: ["crm"], requiredFields: ["unknown"] },
      { connectors: ["crm", "crm"], requiredFields: ["evidence"] },
      { connectors: ["crm"], requiredFields: [""] }
    ]) {
      await assert.rejects(loadManifestWithProfile(file, profile as never), /Schema profile/);
    }
  });
});
