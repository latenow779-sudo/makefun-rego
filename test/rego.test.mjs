import { rego, RegoError } from '../src/rego.js';
import assert from 'node:assert';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('ok -', name); }
  catch (e) { fail++; console.log('FAIL -', name, '\n ', e.message); }
}
const val = (opts) => JSON.parse(rego(opts))[0]?.expressions?.at(-1)?.value;
const rows = (opts) => JSON.parse(rego(opts));

check('arithmetic query', () => assert.equal(val({ query: '1 + 2 * 3' }), 7));
check('undefined query -> []', () => assert.equal(rego({ query: '1 == 2' }), '[]'));
check('complete rule', () => {
  const m = 'package test\np := 42 if { input.x > 1 }';
  assert.equal(val({ modules: [m], input: '{"x":2}', query: 'data.test.p' }), 42);
  assert.equal(rego({ modules: [m], input: '{"x":0}', query: 'data.test.p' }), '[]');
});
check('default rule', () => {
  const m = 'package test\ndefault allow := false\nallow if { input.user == "admin" }';
  assert.equal(rows({ modules: [m], input: '{"user":"bob"}', query: 'x := data.test.allow' })[0].bindings.x, false);
  assert.equal(rows({ modules: [m], input: '{"user":"admin"}', query: 'x := data.test.allow' })[0].bindings.x, true);
});
check('partial set + else + function', () => {
  const m = `package test
    deny contains msg if { input.x < 0; msg := "negative" }
    deny contains msg if { input.x > 100; msg := "too big" }
    grade(x) := "pass" if { x >= 60 } else := "fail" if { true }`;
  assert.deepEqual(val({ modules: [m], input: '{"x":-1}', query: 'data.test.deny' }), ['negative']);
  assert.equal(val({ modules: [m], query: 'data.test.grade(80)' }), 'pass');
  assert.equal(val({ modules: [m], query: 'data.test.grade(10)' }), 'fail');
});
check('object rule + document', () => {
  const m = 'package test\nscores[k] := v if { some k, v in input }';
  assert.deepEqual(val({ modules: [m], input: '{"a":1,"b":2}', query: 'data.test.scores' }), { a: 1, b: 2 });
  assert.deepEqual(val({ modules: [m], input: '{"a":1}', query: 'data.test' }), { scores: { a: 1 } });
});
check('comprehensions', () => {
  assert.deepEqual(val({ query: '[x * 2 | some x in [1,2,3]; x > 1]' }), [4, 6]);
  assert.deepEqual(val({ query: '{x | some x in [1,1,2]}' }), [1, 2]);
  assert.deepEqual(val({ query: '{k: v * 2 | some k, v in {"a": 3}}' }), { a: 6 });
});
check('unification & iteration bindings', () => {
  const r = rows({ input: '[10,20]', query: 'x := input[_]; x > 15' });
  assert.equal(r.length, 1); assert.equal(r[0].bindings.x, 20);
  const r2 = rows({ query: '[a, b] = [1, 2]' });
  assert.equal(r2[0].bindings.a, 1); assert.equal(r2[0].bindings.b, 2);
});
check('in operator', () => {
  assert.equal(val({ query: '2 in [1,2,3]' }), true);
  assert.equal(rows({ query: 'x := 5 in [1,2,3]' })[0].bindings.x, false);
  const r = rows({ query: 'k, v in {"a": 1}' });
  assert.equal(r[0].bindings.k, 'a'); assert.equal(r[0].bindings.v, 1);
});
check('every / not / some', () => {
  assert.equal(rows({ query: 'every x in [2,4] { x % 2 == 0 }' }).length, 1);
  assert.equal(rows({ query: 'every x in [2,3] { x % 2 == 0 }' }).length, 0);
  assert.equal(rows({ input: '{"a":1}', query: 'not input.b' }).length, 1);
  assert.equal(rows({ input: '{"a":1}', query: 'not input.a' }).length, 0);
});
check('builtins', () => {
  assert.equal(val({ query: 'count("héllo")' }), 5);
  assert.equal(val({ query: 'sum({1,2,3})' }), 6);
  assert.deepEqual(val({ query: 'sort({3,1,2})' }), [1, 2, 3]);
  assert.equal(val({ query: 'concat("-", ["a","b"])' }), 'a-b');
  assert.equal(val({ query: 'object.get({"a":{"b":7}}, ["a","b"], 0)' }), 7);
  assert.equal(val({ query: 'sprintf("%s=%d", ["x", 3])' }), 'x=3');
  assert.equal(val({ query: 'regex.match("^a+$", "aaa")' }), true);
  assert.deepEqual(val({ query: 'numbers.range(1, 3)' }), [1, 2, 3]);
  assert.equal(val({ query: 'type_name({1,2})' }), 'set');
  assert.deepEqual(val({ query: '{1,2} | {2,3}' }), [1, 2, 3]);
  assert.deepEqual(val({ query: '{1,2} & {2,3}' }), [2]);
});
check('with modifier', () => {
  const m = 'package test\np := input.x';
  assert.equal(val({ modules: [m], input: '{"x":1}', query: 'data.test.p with input as {"x": 9}' }), 9);
});
check('data document + import alias', () => {
  const m = 'package test\nimport data.lib\np := lib.q';
  assert.equal(val({ modules: [m], data: '{"lib":{"q":5}}', query: 'data.test.p' }), 5);
});
check('conflict error', () => {
  const m = 'package test\np := 1\np := 2';
  assert.throws(() => rego({ modules: [m], query: 'data.test.p' }),
    e => e instanceof RegoError && e.code === 'eval_conflict_error');
});
check('builtin error non-strict undefined, strict throws', () => {
  assert.equal(rego({ query: 'x := 1 / 0' }), '[]');
  assert.throws(() => rego({ query: 'x := 1 / 0', strict: true }),
    e => e.code === 'eval_builtin_error' && /divide by zero/.test(e.message));
});
check('parse error code', () => {
  assert.throws(() => rego({ query: '1 +' }), e => e.code === 'rego_parse_error');
});
check('nested rules & refs iteration', () => {
  const m = `package authz
    allow if { some role in input.roles; role == "admin" }
    allow if { input.public == true }`;
  assert.equal(val({ modules: [m], input: '{"roles":["user","admin"]}', query: 'data.authz.allow' }), true);
  assert.equal(rego({ modules: [m], input: '{"roles":["user"]}', query: 'data.authz.allow' }), '[]');
});
check('string/set/object equality & ordering', () => {
  assert.equal(val({ query: '{"a": [1, {2,3}]} == {"a": [1, {3,2}]}' }), true);
  assert.equal(val({ query: 'max({1, "a", [1]})' })?.length, 1); // array > string > number
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
