import { test } from "node:test";
import assert from "node:assert/strict";
import { ProvenanceRecord } from "../../src/features/copy/record.ts";

test("record stores and retrieves entries by row text", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "row one", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "row two" });
  record.put(owner, "row two", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  assert.deepEqual(record.get("row one"), { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "row two" });
  assert.deepEqual(record.get("row two"), { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  assert.equal(record.get("row three"), undefined);
});

test("record is bounded (LRU eviction)", () => {
  const record = new ProvenanceRecord(3);
  const owner = {};
  record.put(owner, "a", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  record.put(owner, "b", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  record.put(owner, "c", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  assert.equal(record.size, 3);
  record.put(owner, "d", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  assert.equal(record.size, 3);
  assert.equal(record.get("a"), undefined, "oldest entry evicted");
  assert.notEqual(record.get("d"), undefined);
});

test("record retractOwner drops only that owner's entries", () => {
  const record = new ProvenanceRecord();
  const ownerA = {};
  const ownerB = {};
  record.put(ownerA, "shared", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  record.put(ownerB, "other", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  record.retractOwner(ownerA);
  assert.equal(record.get("shared"), undefined);
  assert.notEqual(record.get("other"), undefined);
});

test("record re-putting an owner retracts its previous claim", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "x", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  record.put(owner, "x", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "x" });
  assert.deepEqual(record.get("x"), { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "x" });
  assert.equal(record.size, 1);
});

test("record ignores empty keys", () => {
  const record = new ProvenanceRecord();
  record.put({}, "", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  assert.equal(record.size, 0);
});

test("record clear removes everything", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "a", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "x" });
  record.clear();
  assert.equal(record.size, 0);
  assert.equal(record.get("a"), undefined);
});

test("record put on a taken key moves ownership", () => {
  const record = new ProvenanceRecord();
  const ownerA = {};
  const ownerB = {};
  record.put(ownerA, "k", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "next" });
  record.put(ownerB, "k", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "x" });
  record.retractOwner(ownerA);
  assert.notEqual(record.get("k"), undefined, "entry belongs to B now");
  record.retractOwner(ownerB);
  assert.equal(record.get("k"), undefined);
});
