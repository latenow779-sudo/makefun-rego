# Rego in JavaScript (make.fun spec-rego desk round)

Standalone plain-JavaScript Rego interpreter built for the make.fun bounty
"Rego in JavaScript desk round: Friday 18 December 2026"
(https://make.fun/bounty/desk-spec-rego-20261218, $250 USDC, 50 paid places,
entries close **2026-12-25 12:00 UTC**).

## Bounty requirements (verified 2026-12-22)

- The campaign (spec-rego) rebuilds Rego (OPA v1.23.0 behaviour) in plain
  JavaScript, ES modules, Node 22.18+, no dependencies, no I/O, split into
  96 leaves in the campaign repository `makedotfun/spec-rego`
  (`DESIGN.md` + `design/dag.json`).
- Public API: `rego({modules, data, input, query, strict})` in `src/index.js`
  of the campaign repo; returns canonical JSON text of the result set,
  undefined query is `[]`; OPA errors throw `RegoError` with OPA code/message.
- Scoring is per **leaf**: first valid submission of a leaf whose parents have
  landed takes its weight in points; hidden cases checked against
  OPA v1.23.0 outcomes, no regression, code-quality gate (ESLint complexity
  ≤20, ≤300 lines/file, no node/browser globals in `src/`, ≤24 files).
- Entry: one `DESK.json` exactly
  `{"schema": "makefun/desk-entry/v1", "campaign": "spec-rego"}` sent with
  `makefun desk join`; leaves sent as PR against the campaign repo or on the
  desk while the round is open. GitHub linking optional.
- Free entry (`entry_fee: null`). Reward escrow $250 USDC on Solana.

## This implementation

`src/rego.js` is a self-contained interpreter implementing the same public
API shape (`rego({modules, data, input, query, strict})`, `RegoError`),
covering:

- Lexer/parser: modules (`package`, `import ... as`), queries, rules
  (complete, `default`, `else`, partial set `contains`, partial object,
  functions), bodies separated by `;`/newline.
- Terms: scalars, arrays, objects (any key), sets, refs with variable
  segments (iteration), indexing, calls, operators
  (`in`, `== != < <= > >=`, `|`, `&`, `+ - * / %`), `:=`, `=` unification
  (incl. destructuring patterns), unary minus, raw strings.
- Literals: `not` (negation as failure), `some`, `some x in xs`,
  `some k, v in xs`, `every ... { }`, `with input/data... as ...`.
- Comprehensions: array, set, object.
- Values: OPA ordering (null<boolean<number<string<array<object<set),
  value equality, sorted object/set iteration, set/object JSON encoding.
- Errors: `rego_parse_error`, `eval_conflict_error` (rule/function/object
  keys), `eval_type_error`, `eval_builtin_error`; non-strict builtin errors
  make the call undefined, `strict: true` throws the first.
- Builtins (~60): arithmetic, comparison, aggregates
  (count/sum/product/max/min/sort/all/any), set union/intersection,
  array.concat/reverse/slice, string family (lower/upper/contains/
  startswith/endswith/split/replace/trim*/substring/indexof*/concat/
  sprintf/format_int/to_number), regex.match/is_valid/split/replace/
  find_all_string_submatch_n, object.get/keys/remove/union/union_n,
  keys/values, type predicates, json.marshal/unmarshal/is_valid,
  base64/urlquery encode/decode, bits.*, numbers.range.

Known gaps vs OPA v1.23.0 (not leaf-exact): numbers are JS doubles (no exact
decimal text), error messages approximate OPA wording, no safety/type-check
stages, no annotations/metadata, no template strings, regex is JS RegExp
(not RE2), result-set JSON shape is `{expressions:[{value}],bindings:{}}`
rows. This is a working core, **not** yet split into campaign leaves or
checked against the hidden cases.

## Tests

`node test/rego.test.mjs` — **18 passed, 0 failed** (Node v24.22.1).
Covers arithmetic, undefined query, complete/default/partial-set/object
rules, else, functions, comprehensions, unification, `in`, every/not/some,
builtins, `with`, import alias, conflict/builtin/parse errors, strict mode,
document assembly, ordering/equality.

## Still needed to actually enter/submit

1. make.fun account (Solana keypair sign-in) + Solana wallet to claim USDC.
2. Public GitHub repo containing only `DESK.json` (+ README/LICENSE) for the
   entry, joined via `makefun desk join --campaign spec-rego`
   (DESK.json is prepared in this folder).
3. Pick an unlanded leaf whose parents have landed (check
   https://make.fun/desk/spec-rego), adapt this core into that leaf's owned
   files in a fork of `makedotfun/spec-rego` (≤300 lines/file, quality
   gate), and submit as PR/desk submission before 2026-12-25 12:00 UTC.
4. Optional: link GitHub account for credit attribution.
