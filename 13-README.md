# Wasm Forge

A tiny language called **Forge** that compiles to real WebAssembly in the browser, with a step-through debugger that shows the value stack, locals, call stack and linear memory after every instruction, and a Mandelbrot renderer written in Forge itself.

Live demo: https://abhisheksinghh23.github.io/wasmforge/

## What is in it

| Piece | File | What it does |
| --- | --- | --- |
| Lexer, parser, type checker, code generator | `src/lang.ts` | Turns Forge source into WebAssembly instructions. Errors carry line and column, with hints such as "use `as f64`". |
| Binary encoder, decoder, text printer | `src/wasm.ts` | Writes the `.wasm` binary format by hand (LEB128, sections, function bodies) and reads it back. |
| Step interpreter | `src/interp.ts` | Runs the emitted bytes one instruction at a time for the debugger. Models traps (divide by zero, out-of-bounds memory, bad conversions, step limit, call depth). |
| UI | `src/ui.ts`, `docs/` | Editor, Mandelbrot canvas, debugger, WebAssembly text view. |

The compiled module is instantiated with the browser's own `WebAssembly` engine for the Mandelbrot render. The debugger is a separate interpreter over the same bytes, so the tests check it against the real engine.

## The language

```
fn mandel(cx: f64, cy: f64, max: i32) -> i32 {
  let x = 0.0;
  let y = 0.0;
  let i = 0;
  while i < max && x * x + y * y <= 4.0 {
    let t = x * x - y * y + cx;
    y = 2.0 * x * y + cy;
    x = t;
    i = i + 1;
  }
  return i;
}
```

- Types: `i32` and `f64`. No implicit conversion; use `x as f64` / `y as i32`.
- Statements: `let`, assignment, `if / else`, `while`, `return`, calls.
- Operators: `+ - * / %`, `& | ^ << >>`, comparisons, `&& ||` (short-circuit), `!`, unary `-`.
- Memory: `load_i32`, `store_i32`, `load_f64`, `store_f64` on 1 MiB of linear memory.
- Built-ins: `sqrt`, `abs`, `floor` (f64).
- Every function is exported. Recursion works.

## Tests

```
npm install
npm test
```

The suite (`tests/forge.test.mjs`) covers:

- every example validates with `WebAssembly.validate` and gives known answers (fib(20) = 6765, 168 primes below 1000, and so on);
- the decoder round-trips every emitted instruction;
- the interpreter's results and memory contents match native WebAssembly for the examples, including a full Mandelbrot frame;
- 960 calls of 240 randomly generated i32 and f64 expressions agree between the interpreter and the real engine;
- traps match (divide by zero, overflow, out-of-bounds, NaN conversion);
- operator precedence, short-circuiting and compile-error messages with line numbers.

## Limits

- Two value types only, no strings, arrays or structs; memory is raw bytes.
- The interpreter covers the instructions Forge emits, not all of WebAssembly.
- `npm test` compiles TypeScript to `docs/js`, which is what GitHub Pages serves.

MIT licensed.
