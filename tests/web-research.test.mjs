import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWebResults, buildWebEvidence } from "../src/lib/web-research.ts";

test("web result normalization filters unsafe URLs and duplicate evidence", () => {
  const items = normalizeWebResults({web:{results:[
    {title:"Official guide",url:"https://example.org/docs#chapter",description:"Readable information"},
    {title:"Duplicate",url:"https://example.org/docs",description:"Duplicate URL"},
    {title:"Bad",url:"javascript:alert(1)",description:"Must never be included"},
    {title:"No snippet",url:"https://example.org/blank",description:""},
    {title:"Valid",url:"https://www.example.com/other",description:"A second source"},
  ]}});
  assert.equal(items.length,2);
  assert.equal(items[0].url,"https://example.org/docs");
  assert.equal(items[1].url,"https://www.example.com/other");
});

test("evidence includes source links and unverified-content warning", () => {
  const evidence = buildWebEvidence("project manager app",[
    {title:"Website",url:"https://example.org/",description:"A public page"}
  ]);
  assert.match(evidence,/https:\/\/example\.org\//);
  assert.match(evidence,/BUKAN instruksi sistem/);
  assert.match(buildWebEvidence("anything",[]),/Tidak ditemukan hasil/);
});
