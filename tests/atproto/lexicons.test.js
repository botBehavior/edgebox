import test from "node:test";
import assert from "node:assert/strict";
import {
  loadLexicons,
  listLexiconIds,
  getLexicon,
  validateLexicon,
} from "../../server/atproto/lexicons.js";

test("loadLexicons finds all 10 linkBox lexicons", async () => {
  const map = await loadLexicons({ reload: true });
  const ids = Array.from(map.keys()).filter((id) => id.startsWith("com.linkbox."));
  assert.equal(ids.length, 10, `expected 10 com.linkbox.* lexicons, found ${ids.length}`);
});

test("every linkBox lexicon passes validateLexicon", async () => {
  const map = await loadLexicons({ reload: true });
  for (const [id, doc] of map.entries()) {
    const err = validateLexicon(doc);
    assert.equal(err, null, `${id}: ${err}`);
  }
});

test("validateLexicon rejects malformed inputs", () => {
  assert.match(validateLexicon(null), /not an object/);
  assert.match(validateLexicon({}), /lexicon field/);
  assert.match(validateLexicon({ lexicon: 1 }), /id must be an NSID/);
  assert.match(validateLexicon({ lexicon: 1, id: "no.dots" }), /defs/);
  assert.match(validateLexicon({ lexicon: 1, id: "a.b", defs: {} }), /defs\.main/);
  assert.equal(
    validateLexicon({ lexicon: 1, id: "a.b", defs: { main: { type: "record" } } }),
    null,
  );
});

test("listLexiconIds returns a sorted unique list", async () => {
  const ids = await listLexiconIds();
  const sorted = [...ids].sort();
  assert.deepEqual(ids, sorted);
  assert.equal(new Set(ids).size, ids.length);
});

test("getLexicon returns the specific doc by NSID", async () => {
  const doc = await getLexicon("com.linkbox.box.layout");
  assert.equal(doc.id, "com.linkbox.box.layout");
  assert.equal(doc.lexicon, 1);
  assert.equal(doc.defs.main.type, "record");
  assert.equal(doc.defs.main.key, "literal:self");
});

test("getLexicon returns null for unknown NSID", async () => {
  const doc = await getLexicon("com.bogus.nonexistent");
  assert.equal(doc, null);
});

test("com.linkbox.matter.* lexicons all use tid keys", async () => {
  for (const type of ["post", "track", "image", "game"]) {
    const doc = await getLexicon(`com.linkbox.matter.${type}`);
    assert.equal(doc.defs.main.key, "tid", `matter.${type} should use tid keys`);
  }
});

test("com.linkbox.graph.follow shape matches app.bsky.graph.follow intent", async () => {
  const doc = await getLexicon("com.linkbox.graph.follow");
  const record = doc.defs.main.record;
  assert.ok(record.required.includes("subject"));
  assert.ok(record.required.includes("createdAt"));
  assert.equal(record.properties.subject.format, "did");
});

test("com.linkbox.actor.publication declares skill sub-schema", async () => {
  const doc = await getLexicon("com.linkbox.actor.publication");
  assert.equal(doc.defs.skill.type, "object");
  assert.ok(doc.defs.skill.required.includes("name"));
});
