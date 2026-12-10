import test from "node:test";
import assert from "node:assert/strict";
import {
  diagnoseProviderError, diagnoseEmptyOutput,
  makeCompactStageRequest, makeCompactSystemPrompt,
} from "../src/lib/generation-resilience.ts";

test("quota and key errors are not auto retried", () => {
  assert.deepEqual(diagnoseProviderError({statusCode:429,message:"rate limit"}).code,"quota");
  assert.equal(diagnoseProviderError({statusCode:429,message:"rate limit"}).retryable,false);
  assert.equal(diagnoseProviderError({statusCode:401,message:"Unauthorized"}).code,"auth");
});

test("provider content exhaustion and reasoning-only responses are identifiable", () => {
  assert.equal(diagnoseEmptyOutput("length").code,"output-limit");
  assert.equal(diagnoseEmptyOutput("stop",true).code,"reasoning-only");
  assert.equal(diagnoseEmptyOutput("content-filter").retryable,false);
  assert.equal(diagnoseEmptyOutput("stop").code,"empty");
});

test("short retry prompt bounds long user descriptions", () => {
  const prompt=makeCompactStageRequest(4,"detail ".repeat(1000));
  assert.ok(prompt.length < 2500,prompt.length);
  assert.match(prompt,/layar inti MVP/);
  assert.match(makeCompactSystemPrompt(4),/UX designer/);
  assert.throws(()=>makeCompactStageRequest(-1,"idea"));
});
