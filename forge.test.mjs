import test from "node:test";
import assert from "node:assert/strict";
import { compile, ForgeError } from "../docs/js/lang.js";
import { decodeModule, toWat } from "../docs/js/wasm.js";
import { Machine } from "../docs/js/interp.js";
import { EXAMPLES } from "../docs/js/examples.js";

const native = async (bytes) => (await WebAsm(bytes));
async function WebAsm(bytes) { return (await WebAssembly.instantiate(bytes, {})).instance.exports; }
function interp(c, name, args) {
  const mod = decodeModule(c.bytes);
  const fi = mod.funcs.findIndex((f) => f.name === name);
  const m = new Machine(mod, fi, args);
  m.run(50_000_000);
  return m;
}
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Object.is(a, b) || a === b;

test("every example compiles to a valid WebAssembly module", () => {
  for (const ex of EXAMPLES) {
    const c = compile(ex.source);
    assert.ok(WebAssembly.validate(c.bytes), ex.id);
  }
});

test("decoder round-trips the emitted instructions", () => {
  for (const ex of EXAMPLES) {
    const c = compile(ex.source);
    const mod = decodeModule(c.bytes);
    assert.equal(mod.funcs.length, c.funcs.length);
    mod.funcs.forEach((f, i) => {
      assert.equal(f.name, c.funcs[i].name);
      assert.deepEqual(f.instrs.map((x) => x.op), c.funcs[i].instrs.map((x) => x.op));
      assert.deepEqual(f.instrs.map((x) => x.a), c.funcs[i].instrs.map((x) => x.a));
    });
    assert.ok(toWat(mod).startsWith("(module"));
  }
});

test("compiled code gives known answers (native WebAssembly)", async () => {
  const ex = Object.fromEntries(EXAMPLES.map((e) => [e.id, compile(e.source)]));
  const fib = await native(ex.fib.bytes);
  assert.equal(fib.fib(20), 6765);
  assert.equal((await native(ex.gcd.bytes)).gcd(84, 36), 12);
  assert.equal((await native(ex.sieve.bytes)).sieve(1000), 168);
  assert.equal((await native(ex.floats.bytes)).isqrt(200), 14);
  assert.equal((await native(ex.mandelbrot.bytes)).mandel(0, 0, 50), 50);
  assert.equal((await native(ex.mandelbrot.bytes)).mandel(2, 2, 50), 1);
});

test("interpreter agrees with native WebAssembly on results", async () => {
  const cases = [
    ["fib", "fib", [12]], ["gcd", "gcd", [1071, 462]], ["gcd", "gcd", [17, 5]], ["sieve", "sieve", [200]],
    ["floats", "isqrt", [200]], ["floats", "newton", [2]], ["mandelbrot", "mandel", [-0.5, 0.5, 40]],
    ["mandelbrot", "mandel", [0.3, 0.5, 100]], ["mandelbrot", "color", [7, 50]], ["mandelbrot", "color", [50, 50]],
  ];
  for (const [id, fn, args] of cases) {
    const c = compile(EXAMPLES.find((e) => e.id === id).source);
    const n = (await native(c.bytes))[fn](...args);
    const m = interp(c, fn, args);
    assert.equal(m.trap, null, `${fn} trapped: ${m.trap}`);
    assert.ok(same(m.result.v, n), `${fn}(${args}) interp=${m.result.v} native=${n}`);
  }
});

test("interpreter writes the same memory as native WebAssembly", async () => {
  const c = compile(EXAMPLES.find((e) => e.id === "sieve").source);
  const ex = await native(c.bytes);
  ex.sieve(500);
  const m = interp(c, "sieve", [500]);
  const nat = new Uint8Array(ex.memory.buffer, 0, 2100);
  assert.deepEqual(Array.from(m.memory.subarray(0, 2100)), Array.from(nat));

  const mc = compile(EXAMPLES[0].source);
  const mex = await native(mc.bytes);
  mex.render(24, 16, -0.5, 0, 0.1, 30);
  const mm = interp(mc, "render", [24, 16, -0.5, 0, 0.1, 30]);
  assert.equal(mm.trap, null);
  assert.deepEqual(Array.from(mm.memory.subarray(0, 24 * 16 * 4)), Array.from(new Uint8Array(mex.memory.buffer, 0, 24 * 16 * 4)));
});

test("traps match native behaviour", async () => {
  const c = compile(`fn d(a: i32, b: i32) -> i32 { return a / b; }
fn r(a: i32, b: i32) -> i32 { return a % b; }
fn o(a: i32) -> i32 { return load_i32(a); }
fn t(x: f64) -> i32 { return x as i32; }`);
  const ex = await native(c.bytes);
  for (const [fn, args] of [["d", [1, 0]], ["d", [-2147483648, -1]], ["r", [5, 0]], ["o", [2000000]], ["o", [1048573]], ["t", [1e12]], ["t", [NaN]]]) {
    assert.throws(() => ex[fn](...args), WebAssembly.RuntimeError, `${fn}(${args}) native`);
    const m = interp(c, fn, args);
    assert.ok(m.trap, `${fn}(${args}) interp should trap`);
  }
  assert.equal(interp(c, "r", [-7, 3]).result.v, ex.r(-7, 3));
  assert.equal(interp(c, "d", [-7, 2]).result.v, ex.d(-7, 2));
});

test("operator precedence, shifts, negation and short-circuiting", async () => {
  const c = compile(`
fn p() -> i32 { return 2 + 3 * 4 - 10 / 5; }
fn q() -> i32 { return 1 << 3 | 1 & 3 ^ 2; }
fn n(x: i32) -> i32 { return -x * -3; }
fn m() -> i32 { return -2147483648; }
fn fl() -> f64 { return -1.5 * 2.0; }
fn side(a: i32) -> i32 { store_i32(0, 7); return 1; }
fn sc() -> i32 { store_i32(0, 0); let r = 0 && side(1); return load_i32(0) * 10 + r; }
fn sc2() -> i32 { store_i32(0, 0); let r = 1 || side(1); return load_i32(0) * 10 + r; }
fn sc3() -> i32 { store_i32(0, 0); let r = 1 && side(1); return load_i32(0) * 10 + r; }
fn lg(a: i32, b: i32) -> i32 { return (a > 1 && b > 1) + (a > 1 || b > 1) * 10 + !a * 100; }
`);
  const ex = await native(c.bytes);
  assert.equal(ex.p(), 12);
  assert.equal(ex.q(), 11);
  assert.equal(ex.n(5), 15);
  assert.equal(ex.m(), -2147483648);
  assert.equal(ex.fl(), -3);
  assert.equal(ex.sc(), 0);
  assert.equal(ex.sc2(), 1);
  assert.equal(ex.sc3(), 71);
  assert.equal(ex.lg(2, 0), 10);
  assert.equal(ex.lg(0, 5), 110);
  for (const f of ["p", "q", "m", "fl", "sc", "sc2", "sc3"]) assert.equal(interp(c, f, []).result.v, ex[f](), f);
  assert.equal(interp(c, "n", [5]).result.v, 15);
  assert.equal(interp(c, "lg", [2, 0]).result.v, 10);
});

test("friendly compile errors with line numbers", () => {
  const bad = (src, re) => assert.throws(() => compile(src), (e) => e instanceof ForgeError && re.test(e.message), src);
  bad("fn f() -> i32 { return 1.5; }", /returned value should be i32 but is f64/);
  bad("fn f() -> f64 { return 1; }", /should be f64 but is i32.*1\.0/);
  bad("fn f() { let x = y; }", /unknown variable 'y'/);
  bad("fn f() -> i32 { let x = 1; }", /must return i32/);
  bad("fn f(a: i32) -> i32 { return a + 1.0; }", /matching types/);
  bad("fn f() { g(); }", /unknown function 'g'/);
  bad("fn f() { f(1); }", /takes 0 argument/);
  bad("fn f() -> i32 { return 3000000000; }", /does not fit in i32/);
  bad("fn f() -> f64 { return 1.0 % 2.0; }", /only works on i32/);
  bad("fn f() { let x = 1; let x = 2; }", /already declared/);
  bad("fn f() {\n  let x = 1 +;\n}", /line 2:/);
  bad("fn f() { if 1.0 { } }", /if condition should be i32/);
  bad("fn f() {} fn f() {}", /defined twice/);
  bad("", /at least one function/);
});

test("random expressions agree between interpreter and native WebAssembly", async () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const genI = (d) => {
    if (d === 0 || rnd(4) === 0) return rnd(2) ? String(rnd(2000) - 1000) : ["a", "b"][rnd(2)];
    const ops = ["+", "-", "*", "/", "%", "&", "|", "^", "<<", ">>", "<", "==", ">=", "&&", "||"];
    if (rnd(8) === 0) return `(${genF(d - 1)} < ${genF(d - 1)})`;
    return `(${genI(d - 1)} ${ops[rnd(ops.length)]} ${genI(d - 1)})`;
  };
  const genF = (d) => {
    if (d === 0 || rnd(4) === 0) return rnd(2) ? (rnd(4000) / 7 - 100).toFixed(3) : "(a as f64)";
    const ops = ["+", "-", "*", "/"];
    if (rnd(6) === 0) return `sqrt(abs(${genF(d - 1)}))`;
    if (rnd(8) === 0) return `floor(${genF(d - 1)})`;
    return `(${genF(d - 1)} ${ops[rnd(4)]} ${genF(d - 1)})`;
  };
  let src = "";
  const N = 120;
  for (let i = 0; i < N; i++) src += `fn i${i}(a: i32, b: i32) -> i32 { return ${genI(4)}; }\nfn f${i}(a: i32, b: i32) -> f64 { return ${genF(4)}; }\n`;
  const c = compile(src);
  assert.ok(WebAssembly.validate(c.bytes));
  const ex = await native(c.bytes);
  let checked = 0, trapped = 0;
  for (let i = 0; i < N; i++) {
    for (const [a, b] of [[7, 3], [-12, 5], [0, 9], [100, -4]]) {
      for (const fn of ["i" + i, "f" + i]) {
        let nv, nt = false;
        try { nv = ex[fn](a, b); } catch { nt = true; }
        const m = interp(c, fn, [a, b]);
        if (nt) { assert.ok(m.trap, `${fn}(${a},${b}) native trapped but interp did not`); trapped++; }
        else { assert.equal(m.trap, null, `${fn}(${a},${b}) ${m.trap}`); assert.ok(same(m.result.v, nv), `${fn}(${a},${b}) interp=${m.result.v} native=${nv}`); }
        checked++;
      }
    }
  }
  console.log(`   fuzz: ${checked} calls compared, ${trapped} traps matched`);
});

test("stepping exposes stack, locals and call stack", () => {
  const c = compile(EXAMPLES.find((e) => e.id === "fib").source);
  const mod = decodeModule(c.bytes);
  const m = new Machine(mod, 0, [4]);
  let maxDepth = 0, maxStack = 0;
  while (m.step()) { maxDepth = Math.max(maxDepth, m.frames.length); maxStack = Math.max(maxStack, m.stack.length); }
  assert.equal(m.result.v, 3);
  assert.equal(maxDepth, 4);
  assert.ok(maxStack >= 2);
  assert.ok(m.steps > 50);
});

test("infinite loop is stopped by the step limit", () => {
  const c = compile("fn spin() { while 1 { } }");
  const m = new Machine(decodeModule(c.bytes), 0, []);
  m.run(10_000);
  assert.match(m.trap, /step limit/);
});

test("deep recursion traps instead of hanging", () => {
  const c = compile("fn r(n: i32) -> i32 { return r(n + 1); }");
  const m = new Machine(decodeModule(c.bytes), 0, [0]);
  m.run(100000);
  assert.match(m.trap, /call stack exhausted/);
});
