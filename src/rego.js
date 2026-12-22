// spec-rego standalone subset: plain JS, no dependencies, no I/O.
// Public API mirrors DESIGN.md: rego({modules,data,input,query,strict})
// returns canonical JSON text of the result set; undefined query -> "[]".
export class RegoError extends Error {
  constructor(code, message) { super(message); this.name = 'RegoError'; this.code = code; this.errors = [{ code, message }]; }
}
const err = (c, m) => new RegoError(c, m);
const parseErr = m => err('rego_parse_error', m);
const UNDEF = Symbol('undef');

// ---------- values ----------
export const isObj = v => v !== null && typeof v === 'object' && v.__obj instanceof Map;
export const isSet = v => v !== null && typeof v === 'object' && v.__set instanceof Map;
export function objOf(pairs = []) { const m = new Map(); for (const [k, v] of pairs) m.set(keyOf(k), [k, v]); return { __obj: m }; }
export function setOf(vals = []) { const m = new Map(); for (const v of vals) m.set(keyOf(v), v); return { __set: m }; }
export function keyOf(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return 'b:' + v;
  if (typeof v === 'number') return 'n:' + (Object.is(v, -0) ? '0' : String(v));
  if (typeof v === 'string') return 's:' + JSON.stringify(v);
  if (Array.isArray(v)) return 'a:[' + v.map(keyOf).join(',') + ']';
  if (isSet(v)) return 'set:{' + [...v.__set.keys()].sort().join(',') + '}';
  if (isObj(v)) return 'o:{' + [...v.__obj.entries()].sort((a, b) => cmpStr(a[0], b[0])).map(([k, [, val]]) => k + ':' + keyOf(val)).join(',') + '}';
  return 'u';
}
const cmpStr = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const typeRank = v => v === null ? 0 : typeof v === 'boolean' ? 1 : typeof v === 'number' ? 2 : typeof v === 'string' ? 3 : Array.isArray(v) ? 4 : isObj(v) ? 5 : 6;
export function compare(a, b) {
  const r = typeRank(a) - typeRank(b); if (r) return r;
  if (a === null) return 0;
  if (typeof a === 'boolean') return (a === b) ? 0 : a ? 1 : -1;
  if (typeof a === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string') { const x = [...a], y = [...b]; for (let i = 0; i < Math.min(x.length, y.length); i++) { const d = x[i].codePointAt(0) - y[i].codePointAt(0); if (d) return d; } return x.length - y.length; }
  if (Array.isArray(a)) { for (let i = 0; i < Math.min(a.length, b.length); i++) { const d = compare(a[i], b[i]); if (d) return d; } return a.length - b.length; }
  const ea = entries(a), eb = entries(b);
  for (let i = 0; i < Math.min(ea.length, eb.length); i++) { let d = compare(ea[i][0], eb[i][0]); if (d) return d; d = compare(ea[i][1], eb[i][1]); if (d) return d; }
  return ea.length - eb.length;
}
export const equal = (a, b) => keyOf(a) === keyOf(b);
export function entries(v) { // sorted [key,value] pairs; sets: [elem,elem]
  if (Array.isArray(v)) return v.map((x, i) => [i, x]);
  if (isObj(v)) return [...v.__obj.values()].sort((p, q) => compare(p[0], q[0]));
  if (isSet(v)) return [...v.__set.values()].sort(compare).map(x => [x, x]);
  return [];
}
export function typeName(v) { return v === null ? 'null' : typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : typeof v === 'string' ? 'string' : Array.isArray(v) ? 'array' : isObj(v) ? 'object' : 'set'; }
export function textOf(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === null || typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return '[' + v.map(textOf).join(', ') + ']';
  if (isSet(v)) { const e = entries(v); return e.length ? '{' + e.map(([k]) => textOf(k)).join(', ') + '}' : 'set()'; }
  return '{' + entries(v).map(([k, val]) => textOf(k) + ': ' + textOf(val)).join(', ') + '}';
}
export function toJSONValue(v) { // OPA JSON encoding: set->sorted array, object keys stringified when needed
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(toJSONValue);
  if (isSet(v)) return entries(v).map(([k]) => toJSONValue(k));
  const o = {};
  for (const [k, val] of entries(v)) o[typeof k === 'string' ? k : textOf(k)] = toJSONValue(val);
  return o;
}
function fromJSON(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(fromJSON);
  return objOf(Object.entries(v).map(([k, val]) => [k, fromJSON(val)]));
}
const holds = v => v !== false && v !== UNDEF;

// ---------- lexer ----------
const KEYWORDS = new Set('as contains default else every false if import in not null package some true with'.split(' '));
function tokenize(src) {
  const toks = []; let i = 0, line = 1;
  const push = (type, value, text, nl) => toks.push({ type, value, text, line, nl: !!nl });
  let pendingNL = false;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; pendingNL = true; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    const nl = pendingNL; pendingNL = false;
    const rest = src.slice(i);
    let m;
    if ((m = rest.match(/^(==|!=|<=|>=|:=)/))) { push('punct', m[1], m[1], nl); i += 2; continue; }
    if ('=<>+-*/%&|{}[](),.;:'.includes(c)) { push('punct', c, c, nl); i++; continue; }
    if (c === '"') {
      let j = i + 1, out = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') { const e = src[j + 1]; const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };
          if (e === 'u') { out += String.fromCodePoint(parseInt(src.slice(j + 2, j + 6), 16)); j += 6; }
          else if (e in map) { out += map[e]; j += 2; } else throw parseErr('invalid escape');
        } else { out += src[j]; j++; }
      }
      if (j >= src.length) throw parseErr('unterminated string');
      push('string', out, src.slice(i, j + 1), nl); i = j + 1; continue;
    }
    if (c === '`') { const j = src.indexOf('`', i + 1); if (j < 0) throw parseErr('unterminated raw string'); const s = src.slice(i + 1, j); line += (s.match(/\n/g) || []).length; push('string', s, s, nl); i = j + 1; continue; }
    if (/[0-9]/.test(c) && (m = rest.match(/^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/))) { push('number', Number(m[0]), m[0], nl); i += m[0].length; continue; }
    if (/[A-Za-z_]/.test(c) && (m = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/))) { push(KEYWORDS.has(m[0]) ? 'keyword' : 'ident', m[0], m[0], nl); i += m[0].length; continue; }
    throw parseErr('unexpected character: ' + c);
  }
  push('eof', null, '', pendingNL);
  return toks;
}

// ---------- parser ----------
let anon = 0;
class Parser {
  constructor(src) { this.toks = tokenize(src); this.i = 0; }
  peek(k = 0) { return this.toks[Math.min(this.i + k, this.toks.length - 1)]; }
  next() { return this.toks[this.i++]; }
  is(v) { const t = this.peek(); return (t.type === 'punct' || t.type === 'keyword') && t.value === v; }
  eat(v) { if (this.is(v)) { this.i++; return true; } return false; }
  expect(v) { if (!this.eat(v)) throw parseErr(`expected ${v} but got ${this.peek().text || 'eof'}`); }
  ident() { const t = this.next(); if (t.type !== 'ident' && t.type !== 'keyword') throw parseErr('expected identifier'); return t.value; }

  parseModule() {
    this.expect('package');
    const pkg = this.parseRefPath();
    const imports = [];
    while (this.eat('import')) {
      const path = this.parseRefPath();
      let alias = null;
      if (this.eat('as')) alias = this.ident();
      imports.push({ path, alias });
    }
    const rules = [];
    while (!this.isEof()) { if (this.eat(';')) continue; rules.push(this.parseRule(pkg, imports)); }
    return { package: pkg, imports, rules };
  }
  isEof() { return this.peek().type === 'eof'; }
  parseRefPath() { const parts = [this.ident()]; while (this.eat('.')) parts.push(this.ident()); return parts; }

  parseRule(pkg, imports) {
    const isDefault = this.eat('default');
    // head ref: name (.name)*
    const head = [this.ident()];
    while (this.is('.') && (this.peek(1).type === 'ident' || this.peek(1).type === 'keyword')) { this.next(); head.push(this.next().value); }
    let args = null;
    if (this.eat('(')) { args = []; if (!this.is(')')) { args.push(this.parseTerm()); while (this.eat(',')) args.push(this.parseTerm()); } this.expect(')'); }
    let key = null, value = null, contains = false;
    if (this.eat('contains')) { contains = true; value = this.parseTerm(); }
    else if (this.eat(':=')) value = this.parseTerm();
    else if (this.eat('=')) value = this.parseTerm();
    else if (this.eat('[')) { key = this.parseTerm(); this.expect(']'); if (this.eat(':=') || this.eat('=')) value = this.parseTerm(); }
    const bodies = [this.parseRuleBody(value, contains, args)];
    while (this.eat('else')) {
      let ev = null;
      if (this.eat(':=') || this.eat('=')) ev = this.parseTerm();
      bodies.push(this.parseRuleBody(ev, false, args, true));
    }
    return { package: pkg, imports, head, args, key, contains, isDefault, bodies };
  }
  parseRuleBody(value, contains, args, isElse = false) {
    let body = null;
    if (this.eat('if')) {
      if (this.eat('{')) { body = this.parseBody('}'); this.expect('}'); }
      else body = [this.parseLiteral()];
    } else if (this.is('{') && !isElse) { // v0 style tolerated
      this.next(); body = this.parseBody('}'); this.expect('}');
    }
    return { value, body };
  }
  parseBody(end) {
    const lits = [];
    while (!this.is(end) && !this.isEof()) {
      if (this.eat(';')) continue;
      lits.push(this.parseLiteral());
      if (this.eat(';')) continue;
      if (this.is(end) || this.isEof()) break;
      if (!this.peek().nl) throw parseErr('expected ; or newline between expressions');
    }
    return lits;
  }
  parseQuery() { const b = this.parseBody(null); if (!this.isEof()) throw parseErr('unexpected token in query'); return b; }

  parseLiteral() {
    let lit;
    if (this.eat('not')) lit = { kind: 'not', expr: this.parseLiteral() };
    else if (this.is('some')) {
      // some x, y  |  some x in xs  |  some k, v in xs
      const save = this.i; this.next();
      const vars = [this.ident()];
      while (this.eat(',')) vars.push(this.ident());
      if (this.eat('in')) { const coll = this.parseTerm(); lit = { kind: 'somein', vars, coll }; }
      else if (this.peek().nl || this.is(';') || this.is('}') || this.isEof()) lit = { kind: 'some', vars };
      else { this.i = save; lit = { kind: 'expr', term: this.parseTerm() }; }
    }
    else if (this.eat('every')) {
      const vars = [this.ident()];
      while (this.eat(',')) vars.push(this.ident());
      this.expect('in');
      const coll = this.parseTerm();
      if (!this.eat('{')) throw parseErr('every requires { body }');
      const body = this.parseBody('}'); this.expect('}');
      lit = { kind: 'every', vars, coll, body };
    }
    else lit = { kind: 'expr', term: this.parseTerm() };
    const withs = [];
    while (this.eat('with')) {
      const target = this.parseRefPath(); // input | data.x.y
      this.expect('as');
      withs.push({ target, value: this.parseTerm() });
    }
    if (withs.length) lit.withs = withs;
    return lit;
  }

  // terms with precedence: in < rel < | < & < +- < */%
  parseTerm() { return this.parseIn(); }
  parseIn() {
    const first = this.parseRel();
    if (this.is(',')) { // k, v in xs  (only valid before 'in')
      const save = this.i; this.next();
      const second = this.parseRel();
      if (this.eat('in')) return { kind: 'call', fn: 'internal.member_2', args: [first, second, this.parseRel()] };
      this.i = save; return first;
    }
    if (this.eat('in')) return { kind: 'call', fn: 'internal.member_2', args: [{ kind: 'var', name: '$' + (++anon) }, first, this.parseRel()] };
    return first;
  }
  binLevel(next, ops) {
    let left = this[next]();
    while (true) {
      const t = this.peek();
      const op = ops.find(o => (t.type === 'punct' || t.type === 'keyword') && t.value === o[0]);
      if (!op) return left;
      this.next();
      const right = this[next]();
      left = { kind: 'call', fn: op[1], args: [left, right], infix: true };
    }
  }
  parseRel() { return this.binLevel('parseUnion', [['==', 'equal'], ['!=', 'neq'], ['<', 'lt'], ['<=', 'lte'], ['>', 'gt'], ['>=', 'gte']]); }
  parseUnion() { if (this.noUnion) return this.parseInter(); return this.binLevel('parseInter', [['|', 'union']]); }
  parseTermNoUnion() { const prev=this.noUnion; this.noUnion=true; try { return this.parseTerm(); } finally { this.noUnion=prev; } }
  parseInter() { return this.binLevel('parseAdd', [['&', 'intersection']]); }
  parseAdd() {
    let left = this.parseMul();
    while (this.is('+') || this.is('-')) { const op = this.next().value; const right = this.parseMul(); left = { kind: 'call', fn: op === '+' ? 'plus' : 'minus', args: [left, right], infix: true }; }
    // assignment / unification at expression level handled by caller via parseAssign wrapper
    return left;
  }
  parseMul() { return this.binLevel('parseUnary', [['*', 'mul'], ['/', 'div'], ['%', 'rem']]); }
  parseUnary() {
    if (this.eat('-')) {
      const t = this.peek();
      if (t.type === 'number') { this.next(); return { kind: 'scalar', value: -t.value }; }
      return { kind: 'call', fn: 'minus', args: [{ kind: 'scalar', value: 0 }, this.parseUnary()] };
    }
    return this.parsePostfix();
  }
  parsePostfix() {
    let term = this.parsePrimary();
    while (true) {
      if (this.is('.') && (this.peek(1).type === 'ident' || this.peek(1).type === 'keyword')) {
        this.next(); const name = this.next().value;
        term = appendRef(term, { kind: 'scalar', value: name });
      } else if (this.eat('[')) {
        const idx = this.parseTerm(); this.expect(']');
        term = appendRef(term, idx);
      } else return term;
    }
  }
  parsePrimary() {
    const t = this.peek();
    if (t.type === 'number' || t.type === 'string') { this.next(); return { kind: 'scalar', value: t.value }; }
    if (this.eat('true')) return { kind: 'scalar', value: true };
    if (this.eat('false')) return { kind: 'scalar', value: false };
    if (this.eat('null')) return { kind: 'scalar', value: null };
    if (this.eat('(')) { const e = this.parseTerm(); this.expect(')'); return e; }
    if (this.eat('[')) {
      if (this.eat(']')) return { kind: 'array', elems: [] };
      const first = this.parseTermNoUnion();
      if (this.eat('|')) { const body = this.parseBody(']'); this.expect(']'); return { kind: 'comp', comp: 'array', term: first, body }; }
      const elems = [first];
      while (this.eat(',')) { if (this.is(']')) break; elems.push(this.parseTerm()); }
      this.expect(']');
      return { kind: 'array', elems };
    }
    if (this.eat('{')) {
      if (this.eat('}')) return { kind: 'object', pairs: [] };
      const first = this.parseTermNoUnion();
      if (this.eat('|')) { const body = this.parseBody('}'); this.expect('}'); return { kind: 'comp', comp: 'set', term: first, body }; }
      if (this.eat(':')) {
        const v = this.parseTermNoUnion();
        if (this.eat('|')) { const body = this.parseBody('}'); this.expect('}'); return { kind: 'comp', comp: 'object', key: first, term: v, body }; }
        const pairs = [[first, v]];
        while (this.eat(',')) { if (this.is('}')) break; const k = this.parseTerm(); this.expect(':'); pairs.push([k, this.parseTerm()]); }
        this.expect('}');
        return { kind: 'object', pairs };
      }
      const elems = [first];
      while (this.eat(',')) { if (this.is('}')) break; elems.push(this.parseTerm()); }
      this.expect('}');
      return { kind: 'set', elems };
    }
    if (t.type === 'ident' || t.type === 'keyword') {
      // call or ref/var; dotted path may be builtin name or data ref
      const parts = [this.next().value];
      while (this.is('.') && (this.peek(1).type === 'ident' || this.peek(1).type === 'keyword') && !this.isCallAhead(parts)) {
        // lookahead: consume .name only if it continues a path; postfix handles refs too,
        // but builtin names like object.get( need the full path before '('.
        this.next(); parts.push(this.next().value);
        if (this.is('(')) break;
      }
      if (this.eat('(')) {
        const args = [];
        if (!this.is(')')) { args.push(this.parseTerm()); while (this.eat(',')) args.push(this.parseTerm()); }
        this.expect(')');
        if (parts.length === 1 && parts[0] === 'set' && args.length === 0) return { kind: 'set', elems: [] };
        return { kind: 'call', fn: parts.join('.'), args };
      }
      if (parts.length === 1) {
        if (parts[0] === 'data' || parts[0] === 'input') return { kind: 'ref', root: parts[0], path: [] };
        if (parts[0] === '_') return { kind: 'var', name: '$' + (++anon) };
        return { kind: 'var', name: parts[0] };
      }
      return { kind: 'ref', root: parts[0], path: parts.slice(1).map(p => ({ kind: 'scalar', value: p })) };
    }
    throw parseErr('unexpected token: ' + (t.text || 'eof'));
  }
  isCallAhead() { return false; }
}
function appendRef(term, idx) {
  if (term.kind === 'ref') return { kind: 'ref', root: term.root, path: [...term.path, idx] };
  if (term.kind === 'var') return { kind: 'ref', root: term.name, path: [idx], rootIsVar: true };
  return { kind: 'index', target: term, index: idx };
}
// assignment/unification: wrap parseTerm at literal level
const origParseLiteral = Parser.prototype.parseLiteral;
Parser.prototype.parseLiteral = function () {
  // detect `term := term` / `term = term` where term is var/ref/pattern, not == etc.
  const save = this.i;
  const t = this.peek();
  if (!(t.type === 'keyword' && ['not', 'some', 'every'].includes(t.value))) {
    try {
      const left = this.parseTerm();
      if (this.is(':=') || this.is('=')) {
        const op = this.next().value;
        const right = this.parseTerm();
        const lit = { kind: 'expr', term: { kind: 'call', fn: op === ':=' ? 'assign' : 'eq', args: [left, right] } };
        const withs = [];
        while (this.eat('with')) { const target = this.parseRefPath(); this.expect('as'); withs.push({ target, value: this.parseTerm() }); }
        if (withs.length) lit.withs = withs;
        return lit;
      }
      this.i = save;
    } catch (e) { this.i = save; }
  }
  return origParseLiteral.call(this);
};

// ---------- evaluator ----------
class Ctx {
  constructor(program, data, input, strict) {
    this.program = program; this.data = data; this.input = input; this.strict = strict;
    this.builtinErrors = []; this.ruleCache = new Map(); this.depth = 0;
  }
  clone() { const c = new Ctx(this.program, this.data, this.input, this.strict); c.builtinErrors = this.builtinErrors; c.ruleCache = this.ruleCache; c.depth = this.depth; return c; }
}
const envGet = (env, name) => env.has(name) ? env.get(name) : UNDEF;
function envSet(env, name, v) { const e = new Map(env); e.set(name, v); return e; }

function* evalBody(ctx, body, env) {
  if (!body || body.length === 0) { yield env; return; }
  const [first, ...rest] = body;
  for (const e1 of evalLiteral(ctx, first, env))
    yield* evalBody(ctx, rest, e1);
}
function* evalLiteral(ctx, lit, env) {
  if (lit.withs && lit.withs.length) {
    let c = ctx.clone();
    for (const w of lit.withs) {
      for (const [v] of evalTerm(c, w.value, env)) { // first value
        if (w.target[0] === 'input') c.input = v;
        else if (w.target[0] === 'data') c.data = setPath(c.data, w.target.slice(1), v);
        break;
      }
    }
    const { withs, ...inner } = lit;
    yield* evalLiteral(c, inner, env);
    return;
  }
  if (lit.kind === 'some') { yield env; return; }
  if (lit.kind === 'somein') {
    for (const [coll, e1] of evalTerm(ctx, lit.coll, env)) {
      if (coll === UNDEF) continue;
      for (const [k, v] of entries(coll)) {
        let e = e1;
        if (lit.vars.length === 1) e = bindVar(e, lit.vars[0], v);
        else { e = bindVar(e, lit.vars[0], k); if (e) e = bindVar(e, lit.vars[1], v); }
        if (e) yield e;
      }
    }
    return;
  }
  if (lit.kind === 'every') {
    for (const [coll, e1] of evalTerm(ctx, lit.coll, env)) {
      if (coll === UNDEF) continue;
      let ok = true;
      for (const [k, v] of entries(coll)) {
        let e = e1;
        if (lit.vars.length === 1) e = bindVar(e, lit.vars[0], v);
        else { e = bindVar(e, lit.vars[0], k); if (e) e = bindVar(e, lit.vars[1], v); }
        if (!e) { ok = false; break; }
        let any = false;
        for (const _ of evalBody(ctx, lit.body, e)) { any = true; break; }
        if (!any) { ok = false; break; }
      }
      if (ok) yield e1;
    }
    return;
  }
  if (lit.kind === 'not') {
    // negation as failure: vars in inner not bound outside are existential
    let any = false;
    for (const _ of evalLiteral(ctx, lit.expr, env)) { any = true; break; }
    if (!any) yield env;
    return;
  }
  // expr
  for (const [v, e1] of evalTerm(ctx, lit.term, env)) {
    if (v !== UNDEF && holds(v)) yield e1;
  }
}
function bindVar(env, name, v) {
  const cur = envGet(env, name);
  if (cur === UNDEF) return envSet(env, name, v);
  return equal(cur, v) ? env : null;
}
function setPath(data, path, v) {
  if (!path.length) return v;
  const base = isObj(data) ? objOf(entries(data)) : objOf();
  const [head, ...rest] = path;
  const child = isObj(base) && base.__obj.has(keyOf(head)) ? base.__obj.get(keyOf(head))[1] : objOf();
  base.__obj.set(keyOf(head), [head, setPath(child, rest, v)]);
  return base;
}

// evalTerm yields [value, env]; value UNDEF means undefined (no yield for most, kept for calls)
function* evalTerm(ctx, term, env) {
  switch (term.kind) {
    case 'scalar': yield [term.value, env]; return;
    case 'var': { const v = envGet(env, term.name); if (v !== UNDEF) yield [v, env]; return; }
    case 'array': yield* evalElems(ctx, term.elems, env, vals => vals); return;
    case 'set': yield* evalElems(ctx, term.elems, env, vals => setOf(vals)); return;
    case 'object': {
      const flat = term.pairs.flat();
      yield* evalElems(ctx, flat, env, vals => {
        const pairs = [];
        for (let i = 0; i < vals.length; i += 2) pairs.push([vals[i], vals[i + 1]]);
        const seen = new Set();
        for (const [k] of pairs) { if (seen.has(keyOf(k))) throw err('eval_conflict_error', 'object keys must be unique'); seen.add(keyOf(k)); }
        return objOf(pairs);
      });
      return;
    }
    case 'comp': {
      // comprehension: collect over all body solutions; vars local to comp are fresh each run
      const outerVars = new Set(env.keys());
      const collect = (e) => {
        const local = new Map([...e].filter(([k]) => outerVars.has(k)));
        return local;
      };
      const results = [];
      let lastEnv = env;
      for (const e1 of evalBody(ctx, term.body, collect(env))) {
        lastEnv = e1;
        if (term.comp === 'object') {
          for (const [k, e2] of evalTerm(ctx, term.key, e1))
            for (const [v] of evalTerm(ctx, term.term, e2)) results.push([k, v]);
        } else {
          for (const [v] of evalTerm(ctx, term.term, e1)) results.push(v);
        }
      }
      if (term.comp === 'array') yield [results, env];
      else if (term.comp === 'set') yield [setOf(results), env];
      else {
        const seen = new Map();
        for (const [k, v] of results) {
          if (seen.has(keyOf(k)) && !equal(seen.get(keyOf(k)), v)) throw err('eval_conflict_error', 'object keys must be unique');
          seen.set(keyOf(k), v);
        }
        yield [objOf(results), env];
      }
      return;
    }
    case 'index': {
      for (const [t, e1] of evalTerm(ctx, term.target, env))
        for (const [idx, e2] of evalTerm(ctx, term.index, e1))
          yield* indexValue(t, idx, e2);
      return;
    }
    case 'ref': yield* evalRef(ctx, term, env); return;
    case 'call': yield* evalCall(ctx, term, env); return;
  }
}
function* evalElems(ctx, elems, env, build) {
  if (!elems.length) { yield [build([]), env]; return; }
  const [first, ...rest] = elems;
  for (const [v, e1] of evalTerm(ctx, first, env))
    for (const [vals, e2] of evalElemsList(ctx, rest, e1)) yield [build([v, ...vals]), e2];
}
function* evalElemsList(ctx, elems, env) {
  if (!elems.length) { yield [[], env]; return; }
  const [first, ...rest] = elems;
  for (const [v, e1] of evalTerm(ctx, first, env))
    for (const [vals, e2] of evalElemsList(ctx, rest, e1)) yield [[v, ...vals], e2];
}
function* indexValue(t, idx, env) {
  if (Array.isArray(t)) {
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < t.length) yield [t[idx], env];
    return;
  }
  if (isObj(t)) { const e = t.__obj.get(keyOf(idx)); if (e) yield [e[1], env]; return; }
  if (isSet(t)) { if (t.__set.has(keyOf(idx))) yield [idx, env]; return; }
}
// resolve ref: root data/input/var/import-alias; path segments may be vars (iterate)
function* evalRef(ctx, term, env) {
  let rootVal, rootPath = null; // rootPath: array of strings into data for rules
  if (term.root === 'input') { if (ctx.input === UNDEF) return; rootVal = ctx.input; }
  else if (term.root === 'data') { rootVal = ctx.data; rootPath = []; }
  else if (envGet(env, term.root) !== UNDEF) rootVal = envGet(env, term.root);
  else if (ctx.program.aliases && ctx.program.aliases.has(term.root)) {
    rootPath = ctx.program.aliases.get(term.root);
    rootVal = lookupData(ctx, rootPath);
    if (rootVal === UNDEF && !hasRulePrefix(ctx, rootPath)) return;
  } else return; // unbound var ref -> undefined (safety would catch in OPA)
  yield* walkRef(ctx, rootVal, rootPath, term.path, env);
}
function lookupData(ctx, path) {
  let v = ctx.data;
  for (const p of path) {
    if (isObj(v) && v.__obj.has(keyOf(p))) v = v.__obj.get(keyOf(p))[1];
    else return UNDEF;
  }
  return v;
}
function hasRulePrefix(ctx, path) {
  for (const key of ctx.program.rules.keys()) {
    const parts = key.split('\x00');
    if (path.every((p, i) => parts[i] === p)) return true;
  }
  return false;
}
function* walkRef(ctx, val, dataPath, path, env) {
  if (!path.length) {
    // whole document / rule value
    if (dataPath !== null) {
      const ruleVal = evalRuleAt(ctx, dataPath);
      if (ruleVal !== UNDEF) { yield [mergeDoc(val, ruleVal), env]; return; }
      // document assembled from rules below
      const doc = buildDoc(ctx, dataPath, val);
      if (doc !== UNDEF) { yield [doc, env]; return; }
    }
    if (val !== UNDEF) yield [val, env];
    return;
  }
  const [seg, ...rest] = path;
  if (seg.kind === 'var' && envGet(env, seg.name) === UNDEF) {
    // iterate keys of val + rule children
    const seen = new Map();
    if (val !== UNDEF) for (const [k] of entries(val)) seen.set(keyOf(k), k);
    if (dataPath !== null) for (const child of ruleChildren(ctx, dataPath)) if (!seen.has(keyOf(child))) seen.set(keyOf(child), child);
    for (const k of [...seen.values()].sort(compare)) {
      const e1 = envSet(env, seg.name, k);
      yield* walkRef(ctx, childVal(val, k), dataPath !== null ? [...dataPath, k] : null, rest, e1);
    }
    return;
  }
  for (const [k, e1] of evalTerm(ctx, seg, env)) {
    yield* walkRef(ctx, childVal(val, k), dataPath !== null && typeof k === 'string' ? [...dataPath, k] : null, rest, e1);
  }
}
function childVal(val, k) {
  if (val === UNDEF) return UNDEF;
  if (Array.isArray(val)) return (typeof k === 'number' && k >= 0 && k < val.length) ? val[k] : UNDEF;
  if (isObj(val)) { const e = val.__obj.get(keyOf(k)); return e ? e[1] : UNDEF; }
  if (isSet(val)) return val.__set.has(keyOf(k)) ? k : UNDEF;
  return UNDEF;
}
function ruleChildren(ctx, path) {
  const out = new Set();
  for (const key of ctx.program.rules.keys()) {
    const parts = key.split('\x00');
    if (parts.length > path.length && path.every((p, i) => parts[i] === p)) out.add(parts[path.length]);
  }
  return [...out];
}
function mergeDoc(base, ruleVal) {
  if (isObj(base) && isObj(ruleVal)) return objOf([...entries(base), ...entries(ruleVal)]);
  return ruleVal;
}
function buildDoc(ctx, path, base) {
  const children = ruleChildren(ctx, path);
  if (!children.length) return base === UNDEF ? UNDEF : base;
  const pairs = isObj(base) ? [...entries(base)] : [];
  for (const child of children) {
    const childPath = [...path, child];
    const rv = evalRuleAt(ctx, childPath);
    const childBase = lookupData(ctx, childPath);
    const v = rv !== UNDEF ? mergeDoc(childBase, rv) : buildDoc(ctx, childPath, childBase);
    if (v !== UNDEF) pairs.push([child, v]);
  }
  return objOf(pairs);
}

// ---------- rules ----------
function evalRuleAt(ctx, path) {
  const key = path.join('\x00');
  const defs = ctx.program.rules.get(key);
  if (!defs || !defs.length) return UNDEF;
  if (ctx.ruleCache.has(key)) return ctx.ruleCache.get(key);
  if (ctx.depth > 200) throw err('eval_builtin_error', 'rule recursion too deep');
  ctx.depth++;
  try {
    const result = computeRule(ctx, path, defs);
    ctx.ruleCache.set(key, result);
    return result;
  } finally { ctx.depth--; }
}
function computeRule(ctx, path, defs) {
  const kind = defs[0].args ? 'function' : defs[0].contains ? 'set' : defs[0].key ? 'object' : 'complete';
  if (kind === 'function') return UNDEF; // functions evaluated via call
  let found = UNDEF, foundFrom = null;
  const setVals = [], objPairs = [];
  let defaultVal = UNDEF;
  for (const def of defs) {
    for (const branch of def.bodies) {
      const envs = branch.body ? evalBody(ctx, branch.body, new Map()) : [new Map()];
      let branchProduced = false;
      for (const env of envs) {
        if (kind === 'set') {
          for (const [v] of evalTerm(ctx, branch.value, env)) { setVals.push(v); branchProduced = true; }
        } else if (kind === 'object') {
          for (const [k, e1] of evalTerm(ctx, def.key, env))
            for (const [v] of evalTerm(ctx, branch.value || { kind: 'scalar', value: true }, e1)) { objPairs.push([k, v]); branchProduced = true; }
        } else {
          const valTerm = branch.value || { kind: 'scalar', value: true };
          for (const [v] of evalTerm(ctx, valTerm, env)) {
            branchProduced = true;
            if (def.isDefault) { defaultVal = v; continue; }
            if (found === UNDEF) { found = v; foundFrom = def; }
            else if (!equal(found, v)) throw err('eval_conflict_error', `rule data.${path.join('.')} produced conflicting values:\n  ${textOf(found)}\n  ${textOf(v)}`);
          }
        }
      }
      if (branchProduced && def.bodies.length > 1) break; // else chain: first matching branch wins
    }
  }
  if (kind === 'set') return setVals.length ? setOf(setVals) : UNDEF;
  if (kind === 'object') {
    if (!objPairs.length) return UNDEF;
    const seen = new Map();
    for (const [k, v] of objPairs) {
      if (seen.has(keyOf(k)) && !equal(seen.get(keyOf(k)), v)) throw err('eval_conflict_error', 'object keys must be unique');
      seen.set(keyOf(k), v);
    }
    return objOf(objPairs);
  }
  return found !== UNDEF ? found : defaultVal;
}
function callUserFunction(ctx, path, argVals) {
  const defs = ctx.program.rules.get(path.join('\x00'));
  if (!defs) return UNDEF;
  let found = UNDEF;
  for (const def of defs) {
    if (!def.args || def.args.length !== argVals.length) continue;
    for (const branch of def.bodies) {
      let env = new Map(); let ok = true;
      def.args.forEach((a, i) => { if (a.kind === 'var') { const e = bindVar(env, a.name, argVals[i]); if (!e) ok = false; else env = e; } });
      if (!ok) continue;
      const envs = branch.body ? evalBody(ctx, branch.body, env) : [env];
      let produced = false;
      for (const e1 of envs) {
        for (const [v] of evalTerm(ctx, branch.value || { kind: 'scalar', value: true }, e1)) {
          produced = true;
          if (found === UNDEF) found = v;
          else if (!equal(found, v)) throw err('eval_conflict_error', `function data.${path.join('.')} produced conflicting values for the same inputs:\n  ${textOf(found)}\n  ${textOf(v)}`);
        }
      }
      if (produced && def.bodies.length > 1) break;
    }
  }
  return found;
}

// ---------- calls & builtins ----------
function* evalCall(ctx, term, env) {
  const fn = term.fn;
  if (fn === 'assign') {
    for (const [v, e1] of evalTerm(ctx, term.args[1], env)) {
      const e2 = unify(ctx, term.args[0], v, e1, true);
      if (e2) yield [true, e2];
    }
    return;
  }
  if (fn === 'eq') { // unification
    yield* unifyTerms(ctx, term.args[0], term.args[1], env);
    return;
  }
  if (fn === 'internal.member_2') {
    const [kTerm, vTerm, collTerm] = term.args;
    const bound = (kTerm.kind==='var' && kTerm.name.startsWith('$') || !freeVars(kTerm, env).size) && !freeVars(vTerm, env).size;
    for (const [coll, e1] of evalTerm(ctx, collTerm, env)) {
      let found = false;
      for (const [k, v] of entries(coll)) {
        let e = unify(ctx, kTerm, k, e1);
        if (e) e = unify(ctx, vTerm, v, e);
        if (e) { found = true; if (!bound) yield [true, e]; }
      }
      if (bound) yield [found, e1];
    }
    return;
  }
  // evaluate args (cartesian)
  for (const [argVals, e1] of evalElemsList(ctx, term.args, env)) {
    let result;
    try {
      result = callBuiltin(ctx, fn, argVals, term);
    } catch (e) {
      if (e instanceof RegoError && (e.code === 'eval_builtin_error' || e.code === 'eval_type_error')) {
        ctx.builtinErrors.push(e);
        continue; // undefined
      }
      throw e;
    }
    if (result !== UNDEF) yield [result, e1];
  }
}
function* unifyTerms(ctx, a, b, env) {
  // try evaluating both; if one side has unbound vars, unify pattern
  const aVars = freeVars(a, env), bVars = freeVars(b, env);
  if (!aVars.size && !bVars.size) {
    for (const [va, e1] of evalTerm(ctx, a, env))
      for (const [vb, e2] of evalTerm(ctx, b, e1))
        if (equal(va, vb)) yield [true, e2];
    return;
  }
  if (aVars.size && !bVars.size) {
    for (const [vb, e1] of evalTerm(ctx, b, env)) { const e2 = unify(ctx, a, vb, e1); if (e2) yield [true, e2]; }
    return;
  }
  if (bVars.size && !aVars.size) {
    for (const [va, e1] of evalTerm(ctx, a, env)) { const e2 = unify(ctx, b, va, e1); if (e2) yield [true, e2]; }
    return;
  }
  // both have vars: evaluate a (may iterate refs), then unify b
  let any = false;
  for (const [va, e1] of evalTerm(ctx, a, env)) { any = true; const e2 = unify(ctx, b, va, e1); if (e2) yield [true, e2]; }
  if (!any) for (const [vb, e1] of evalTerm(ctx, b, env)) { const e2 = unify(ctx, a, vb, e1); if (e2) yield [true, e2]; }
}
function freeVars(term, env, out = new Set()) {
  if (!term || typeof term !== 'object') return out;
  if (term.kind === 'var' && envGet(env, term.name) === UNDEF) out.add(term.name);
  for (const v of Object.values(term)) {
    if (Array.isArray(v)) v.forEach(x => freeVars(x, env, out));
    else if (v && typeof v === 'object' && v.kind) freeVars(v, env, out);
  }
  return out;
}
function unify(ctx, pattern, value, env, assign = false) {
  switch (pattern.kind) {
    case 'var': return bindVar(env, pattern.name, value);
    case 'scalar': return equal(pattern.value, value) ? env : null;
    case 'array': {
      if (!Array.isArray(value) || value.length !== pattern.elems.length) return null;
      let e = env;
      for (let i = 0; i < pattern.elems.length; i++) { e = unify(ctx, pattern.elems[i], value[i], e); if (!e) return null; }
      return e;
    }
    case 'object': {
      if (!isObj(value)) return null;
      let e = env;
      for (const [kTerm, vTerm] of pattern.pairs) {
        let matched = false;
        for (const [k, v] of entries(value)) {
          const e1 = unify(ctx, kTerm, k, e);
          if (e1) { const e2 = unify(ctx, vTerm, v, e1); if (e2) { e = e2; matched = true; break; } }
        }
        if (!matched) return null;
      }
      return e;
    }
    case 'set': {
      if (!isSet(value) || value.__set.size !== pattern.elems.length) return null;
      let e = env;
      for (const el of pattern.elems) {
        let matched = false;
        for (const v of value.__set.values()) { const e1 = unify(ctx, el, v, e); if (e1) { e = e1; matched = true; break; } }
        if (!matched) return null;
      }
      return e;
    }
    default: {
      for (const [v, e1] of evalTerm(ctx, pattern, env)) if (equal(v, value)) return e1;
      return null;
    }
  }
}

const typeErr = (fn, n, want, got) => err('eval_type_error', `${fn}: operand ${n} must be ${want} but got ${typeName(got)}`);
function needNum(fn, n, v) { if (typeof v !== 'number') throw typeErr(fn, n, 'number', v); return v; }
function needStr(fn, n, v) { if (typeof v !== 'string') throw typeErr(fn, n, 'string', v); return v; }
function needArr(fn, n, v) { if (!Array.isArray(v)) throw typeErr(fn, n, 'array', v); return v; }
function needObj(fn, n, v) { if (!isObj(v)) throw typeErr(fn, n, 'object', v); return v; }
function needSet(fn, n, v) { if (!isSet(v)) throw typeErr(fn, n, 'set', v); return v; }
const codePoints = s => [...s];

function callBuiltin(ctx, fn, a, term) {
  // user function? fn may be name in current package / alias path — resolved via program.fnIndex
  const B = BUILTINS[fn];
  if (!B) {
    const path = ctx.program.fnIndex.get(fn) || ctx.program.fnIndex.get(fn.replace(/^data\./, ''));
    if (path) return callUserFunction(ctx, path, a);
    throw err('rego_type_error', `undefined function ${fn}`);
  }
  return B(ctx, a);
}
const BUILTINS = {
  // arithmetic
  plus: (c, [x, y]) => needNum('plus', 1, x) + needNum('plus', 2, y),
  minus: (c, [x, y]) => needNum('minus', 1, x) - needNum('minus', 2, y),
  mul: (c, [x, y]) => needNum('mul', 1, x) * needNum('mul', 2, y),
  div: (c, [x, y]) => { needNum('div', 1, x); needNum('div', 2, y); if (y === 0) throw err('eval_builtin_error', 'div: divide by zero'); return x / y; },
  rem: (c, [x, y]) => { needNum('rem', 1, x); needNum('rem', 2, y); if (y === 0) throw err('eval_builtin_error', 'rem: divide by zero'); return x % y; },
  abs: (c, [x]) => Math.abs(needNum('abs', 1, x)),
  ceil: (c, [x]) => Math.ceil(needNum('ceil', 1, x)),
  floor: (c, [x]) => Math.floor(needNum('floor', 1, x)),
  round: (c, [x]) => Math.round(needNum('round', 1, x)),
  numbers: {},
  // comparison
  equal: (c, [x, y]) => equal(x, y),
  neq: (c, [x, y]) => !equal(x, y),
  lt: (c, [x, y]) => compare(x, y) < 0,
  lte: (c, [x, y]) => compare(x, y) <= 0,
  gt: (c, [x, y]) => compare(x, y) > 0,
  gte: (c, [x, y]) => compare(x, y) >= 0,
  // aggregates
  count: (c, [x]) => {
    if (typeof x === 'string') return codePoints(x).length;
    if (Array.isArray(x)) return x.length;
    if (isObj(x)) return x.__obj.size;
    if (isSet(x)) return x.__set.size;
    throw err('eval_type_error', `count: operand 1 must be one of {array, object, set, string} but got ${typeName(x)}`);
  },
  sum: (c, [x]) => entries(needSetOrArr('sum', x)).reduce((s, [, v]) => s + needNum('sum', 1, v), 0),
  product: (c, [x]) => entries(needSetOrArr('product', x)).reduce((s, [, v]) => s * needNum('product', 1, v), 1),
  max: (c, [x]) => { const e = entries(needSetOrArr('max', x)); return e.length ? e.map(([, v]) => v).sort(compare).at(-1) : UNDEF; },
  min: (c, [x]) => { const e = entries(needSetOrArr('min', x)); return e.length ? e.map(([, v]) => v).sort(compare)[0] : UNDEF; },
  sort: (c, [x]) => entries(needSetOrArr('sort', x)).map(([, v]) => v).sort(compare),
  all: (c, [x]) => entries(needSetOrArr('all', x)).every(([, v]) => v === true),
  any: (c, [x]) => entries(needSetOrArr('any', x)).some(([, v]) => v === true),
  // sets
  union: (c, [x, y]) => setOf([...needSet('union', 1, x).__set.values(), ...needSet('union', 2, y).__set.values()]),
  intersection: (c, [x, y]) => {
    if (isSet(x) && isSet(y)) return setOf([...x.__set.values()].filter(v => y.__set.has(keyOf(v))));
    // set of sets form handled by intersection(x) below via arity
    throw typeErr('intersection', 1, 'set', x);
  },
  // arrays
  'array.concat': (c, [x, y]) => [...needArr('array.concat', 1, x), ...needArr('array.concat', 2, y)],
  'array.reverse': (c, [x]) => [...needArr('array.reverse', 1, x)].reverse(),
  'array.slice': (c, [x, i, j]) => needArr('array.slice', 1, x).slice(i, j),
  concat: (c, [sep, arr]) => { needStr('concat', 1, sep); return needArr('concat', 2, arr).map(v => needStr('concat', 2, v)).join(sep); },
  // strings
  lower: (c, [x]) => needStr('lower', 1, x).toLowerCase(),
  upper: (c, [x]) => needStr('upper', 1, x).toUpperCase(),
  contains: (c, [x, y]) => needStr('contains', 1, x).includes(needStr('contains', 2, y)),
  startswith: (c, [x, y]) => needStr('startswith', 1, x).startsWith(needStr('startswith', 2, y)),
  endswith: (c, [x, y]) => needStr('endswith', 1, x).endsWith(needStr('endswith', 2, y)),
  split: (c, [x, d]) => needStr('split', 1, x).split(needStr('split', 2, d)),
  replace: (c, [x, oldS, newS]) => needStr('replace', 1, x).split(needStr('replace', 2, oldS)).join(needStr('replace', 3, newS)),
  trim: (c, [x, cut]) => { needStr('trim', 1, x); needStr('trim', 2, cut); const s = new Set(codePoints(cut)); const a = codePoints(x); let i = 0, j = a.length; while (i < j && s.has(a[i])) i++; while (j > i && s.has(a[j - 1])) j--; return a.slice(i, j).join(''); },
  trim_prefix: (c, [x, p]) => needStr('trim_prefix', 1, x).startsWith(needStr('trim_prefix', 2, p)) ? x.slice(p.length) : x,
  trim_suffix: (c, [x, p]) => needStr('trim_suffix', 1, x).endsWith(needStr('trim_suffix', 2, p)) ? x.slice(0, x.length - p.length) : x,
  substring: (c, [x, start, len]) => { const a = codePoints(needStr('substring', 1, x)); const s = start < 0 ? 0 : start; return len < 0 ? a.slice(s).join('') : a.slice(s, s + len).join(''); },
  indexof: (c, [x, sub]) => { needStr('indexof', 1, x); needStr('indexof', 2, sub); const i = x.indexOf(sub); return i < 0 ? -1 : codePoints(x.slice(0, i)).length; },
  indexof_n: (c, [x, sub]) => { needStr('indexof_n', 1, x); needStr('indexof_n', 2, sub); const out = []; let i = 0; while (true) { const j = x.indexOf(sub, i); if (j < 0) break; out.push(codePoints(x.slice(0, j)).length); i = j + Math.max(1, sub.length); } return out; },
  format_int: (c, [x, base]) => { needNum('format_int', 1, x); return Math.trunc(x).toString(base); },
  to_number: (c, [x]) => { if (typeof x === 'number') return x; if (typeof x === 'string') { const n = Number(x); if (x.trim() !== '' && !Number.isNaN(n)) return n; } throw err('eval_builtin_error', `to_number: cannot convert ${textOf(x)} to number`); },
  sprintf: (c, [fmt, args]) => sprintf(needStr('sprintf', 1, fmt), needArr('sprintf', 2, args)),
  // regex (JS RegExp approximation of RE2)
  'regex.match': (c, [pat, x]) => new RegExp(needStr('regex.match', 1, pat)).test(needStr('regex.match', 2, x)),
  'regex.is_valid': (c, [pat]) => { try { new RegExp(pat); return true; } catch { return false; } },
  'regex.split': (c, [pat, x]) => needStr('regex.split', 2, x).split(new RegExp(needStr('regex.split', 1, pat))),
  'regex.replace': (c, [x, pat, repl]) => needStr('regex.replace', 1, x).replace(new RegExp(needStr('regex.replace', 2, pat), 'g'), needStr('regex.replace', 3, repl)),
  'regex.find_all_string_submatch_n': (c, [pat, x, n]) => {
    const re = new RegExp(needStr('regex.find_all_string_submatch_n', 1, pat), 'g');
    const out = []; let m;
    while ((m = re.exec(needStr('regex.find_all_string_submatch_n', 2, x))) && (n < 0 || out.length < n)) { out.push([...m].map(s => s ?? '')); if (m[0] === '') re.lastIndex++; }
    return out;
  },
  // objects
  'object.get': (c, [o, key, def]) => { needObj('object.get', 1, o); const path = Array.isArray(key) ? key : [key]; let v = o; for (const p of path) { v = childVal(v, p); if (v === UNDEF) return def; } return v; },
  'object.keys': (c, [o]) => setOf(entries(needObj('object.keys', 1, o)).map(([k]) => k)),
  'object.remove': (c, [o, keys]) => { needObj('object.remove', 1, o); const ks = new Set(entries(keys).map(([, v]) => keyOf(v))); return objOf(entries(o).filter(([k]) => !ks.has(keyOf(k)))); },
  'object.union': (c, [a, b]) => deepUnion(needObj('object.union', 1, a), needObj('object.union', 2, b)),
  'object.union_n': (c, [arr]) => needArr('object.union_n', 1, arr).reduce((acc, o) => deepUnion(acc, needObj('object.union_n', 1, o)), objOf()),
  keys: (c, [o]) => setOf(entries(needObj('keys', 1, o)).map(([k]) => k)),
  values: (c, [o]) => setOf(entries(needObj('values', 1, o)).map(([, v]) => v)),
  // type / conversion
  type_name: (c, [x]) => typeName(x),
  is_number: (c, [x]) => typeof x === 'number',
  is_string: (c, [x]) => typeof x === 'string',
  is_boolean: (c, [x]) => typeof x === 'boolean',
  is_array: (c, [x]) => Array.isArray(x),
  is_set: (c, [x]) => isSet(x),
  is_object: (c, [x]) => isObj(x),
  is_null: (c, [x]) => x === null,
  'json.marshal': (c, [x]) => JSON.stringify(toJSONValue(x)),
  'json.unmarshal': (c, [x]) => { try { return fromJSON(JSON.parse(needStr('json.unmarshal', 1, x))); } catch { throw err('eval_builtin_error', 'json.unmarshal: invalid JSON'); } },
  'json.is_valid': (c, [x]) => { try { JSON.parse(x); return true; } catch { return false; } },
  // encoding
  'base64.encode': (c, [x]) => btoa(unescape(encodeURIComponent(needStr('base64.encode', 1, x)))),
  'base64.decode': (c, [x]) => { try { return decodeURIComponent(escape(atob(needStr('base64.decode', 1, x)))); } catch { throw err('eval_builtin_error', 'base64.decode: illegal base64 data'); } },
  'urlquery.encode': (c, [x]) => encodeURIComponent(needStr('urlquery.encode', 1, x)),
  'urlquery.decode': (c, [x]) => decodeURIComponent(needStr('urlquery.decode', 1, x).replace(/\+/g, ' ')),
  // bits
  'bits.or': (c, [x, y]) => (needNum('bits.or', 1, x) | needNum('bits.or', 2, y)),
  'bits.and': (c, [x, y]) => (needNum('bits.and', 1, x) & needNum('bits.and', 2, y)),
  'bits.negate': (c, [x]) => ~needNum('bits.negate', 1, x),
  'bits.xor': (c, [x, y]) => (needNum('bits.xor', 1, x) ^ needNum('bits.xor', 2, y)),
  'bits.lsh': (c, [x, y]) => needNum('bits.lsh', 1, x) << needNum('bits.lsh', 2, y),
  'bits.rsh': (c, [x, y]) => needNum('bits.rsh', 1, x) >> needNum('bits.rsh', 2, y),
  // numbers.range
  'numbers.range': (c, [a, b]) => { needNum('numbers.range', 1, a); needNum('numbers.range', 2, b); const out = []; if (a <= b) for (let i = a; i <= b; i++) out.push(i); else for (let i = a; i >= b; i--) out.push(i); return out; },
  'rand.intn': () => { throw err('eval_builtin_error', 'rand.intn: not supported (no randomness)'); },
};
delete BUILTINS.numbers;
function needSetOrArr(fn, x) { if (Array.isArray(x) || isSet(x)) return x; throw err('eval_type_error', `${fn}: operand 1 must be one of {array, set} but got ${typeName(x)}`); }
function deepUnion(a, b) {
  const pairs = new Map(entries(a).map(([k, v]) => [keyOf(k), [k, v]]));
  for (const [k, v] of entries(b)) {
    const cur = pairs.get(keyOf(k));
    if (cur && isObj(cur[1]) && isObj(v)) pairs.set(keyOf(k), [k, deepUnion(cur[1], v)]);
    else pairs.set(keyOf(k), [k, v]);
  }
  return objOf([...pairs.values()]);
}
function sprintf(fmt, args) {
  let i = 0;
  return fmt.replace(/%([-+ #0]*)(\d+)?(?:\.(\d+))?([vdsqft%])/g, (m, flags, width, prec, verb) => {
    if (verb === '%') return '%';
    const v = args[i++];
    let s;
    if (verb === 'v') s = typeof v === 'string' ? v : textOf(v);
    else if (verb === 's') s = typeof v === 'string' ? v : textOf(v);
    else if (verb === 'q') s = JSON.stringify(typeof v === 'string' ? v : textOf(v));
    else if (verb === 'd') s = String(Math.trunc(v));
    else if (verb === 'f') s = Number(v).toFixed(prec !== undefined ? Number(prec) : 6);
    else if (verb === 't') s = String(!!v);
    if (width) { const w = Number(width); s = flags.includes('-') ? s.padEnd(w) : s.padStart(w, flags.includes('0') && verb !== 's' ? '0' : ' '); }
    return s;
  });
}

// ---------- program assembly ----------
function buildProgram(modules) {
  const rules = new Map(); // pathKey -> defs
  const fnIndex = new Map(); // simple/dotted name -> path
  const aliases = new Map();
  for (const mod of modules) {
    for (const imp of mod.imports) {
      if (imp.path[0] === 'data') aliases.set(imp.alias || imp.path.at(-1), imp.path.slice(1));
      else if (imp.path[0] === 'input') aliases.set(imp.alias || 'input', null);
      // future.keywords / rego.v1 etc: no-op
    }
    for (const rule of mod.rules) {
      const path = [...mod.package, ...rule.head];
      const key = path.join('\x00');
      if (!rules.has(key)) rules.set(key, []);
      rules.get(key).push(rule);
      if (rule.args) {
        fnIndex.set(rule.head.join('.'), path);
        fnIndex.set(rule.head.at(-1), path);
        fnIndex.set(path.join('.'), path);
      }
    }
    // same-package rule refs: alias rule head name -> path (for refs via var root fallback)
    for (const rule of mod.rules) aliases.set(rule.head[0], [...mod.package, rule.head[0]]);
  }
  return { rules, fnIndex, aliases };
}

export function rego({ modules = [], data, input, query, strict = false } = {}) {
  if (typeof query !== 'string') throw parseErr('query is required');
  const mods = modules.map(src => new Parser(src).parseModule());
  const program = buildProgram(mods);
  const dataVal = data !== undefined ? fromJSON(JSON.parse(data)) : objOf();
  const inputVal = input !== undefined ? fromJSON(JSON.parse(input)) : UNDEF;
  const body = new Parser(query).parseQuery();
  const ctx = new Ctx(program, dataVal, inputVal, strict);
  const rows = [];
  for (const env of evalBody(ctx, body, new Map())) {
    // expression values: re-evaluate each expr literal's term in env for the row
    const expressions = [];
    for (const lit of body) {
      if (lit.kind === 'expr') {
        let val = true;
        for (const [v] of evalTerm(ctx, lit.term, env)) { val = v; break; }
        expressions.push({ value: toJSONValue(val) });
      }
    }
    const bindings = {};
    for (const [k, v] of env) if (!k.startsWith('$')) bindings[k] = toJSONValue(v);
    rows.push({ expressions, bindings });
  }
  if (strict && ctx.builtinErrors.length) throw ctx.builtinErrors[0];
  return JSON.stringify(rows);
}
export default rego;
