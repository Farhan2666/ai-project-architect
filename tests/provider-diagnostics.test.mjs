import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyProviderFailure,
  describeEmptyGeneration,
  createDiagnosableTextStream,
  STREAM_ERROR_MARKER,
} from "../src/lib/provider-diagnostics.ts";

async function* emit(...parts) {
  for (const part of parts) yield part;
}
async function streamText(stream) {
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}
test("successful provider stream passes through text unchanged", async () => {
  const text = await streamText(createDiagnosableTextStream(emit(
    {type:"text-delta",text:"## Brand\n"}, {type:"text-delta",text:"Nama: Atlas"}, {type:"finish-step",finishReason:"stop"},
  )));
  assert.equal(text,"## Brand\nNama: Atlas");
  assert.ok(!text.includes(STREAM_ERROR_MARKER));
});
test("post-200 provider errors are visible without raw credentials", async () => {
  const upstream = {statusCode:429,message:"Secret-Key=do-not-show; exceeded quota"};
  const body = await streamText(createDiagnosableTextStream(emit({type:"error",error:upstream})));
  assert.ok(body.includes(STREAM_ERROR_MARKER));
  assert.ok(body.includes("Kuota"));
  assert.ok(!body.includes("do-not-show"));
});
test("empty and reasoning-only streams produce actionable errors", async () => {
  const empty=await streamText(createDiagnosableTextStream(emit({type:"finish-step",finishReason:"stop"})));
  assert.match(empty,/tanpa teks/);
  const reasoning=await streamText(createDiagnosableTextStream(emit({type:"reasoning-delta",text:"private"},{type:"finish-step",finishReason:"length"})));
  assert.match(reasoning,/token output/);
  assert.ok(!reasoning.includes("private"));
});
test("error mapping distinguishes auth and unavailable models", () => {
  assert.equal(classifyProviderFailure({status:401,message:"invalid key"}).code,"invalid-key");
  assert.equal(classifyProviderFailure({status:404,message:"model not found"}).code,"model-unavailable");
  assert.match(describeEmptyGeneration("length",false),/token/);
});
