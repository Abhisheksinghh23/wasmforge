// Forge: lexer, parser, type checker and WebAssembly code generator.
import { encodeModule } from "./wasm.js";
export class ForgeError extends Error {
    constructor(message, line, col) {
        super(`line ${line}:${col}: ${message}`);
        this.line = line;
        this.col = col;
    }
}
const KEYWORDS = new Set(["fn", "let", "if", "else", "while", "return", "as"]);
const PUNCT3 = ["<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "->"];
export function lex(src) {
    const toks = [];
    let i = 0, line = 1, col = 1;
    const adv = (n = 1) => { for (let k = 0; k < n; k++) {
        if (src[i] === "\n") {
            line++;
            col = 1;
        }
        else
            col++;
        i++;
    } };
    while (i < src.length) {
        const c = src[i];
        if (c === " " || c === "\t" || c === "\r" || c === "\n") {
            adv();
            continue;
        }
        if (c === "/" && src[i + 1] === "/") {
            while (i < src.length && src[i] !== "\n")
                adv();
            continue;
        }
        const start = { line, col };
        if (/[0-9]/.test(c)) {
            let j = i;
            while (/[0-9]/.test(src[j] ?? ""))
                j++;
            if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
                j++;
                while (/[0-9]/.test(src[j] ?? ""))
                    j++;
            }
            if (/[eE]/.test(src[j] ?? "") && /[-+0-9]/.test(src[j + 1] ?? "")) {
                j += 2;
                while (/[0-9]/.test(src[j] ?? ""))
                    j++;
            }
            toks.push({ t: "num", v: src.slice(i, j), ...start });
            adv(j - i);
        }
        else if (/[A-Za-z_]/.test(c)) {
            let j = i;
            while (/[A-Za-z0-9_]/.test(src[j] ?? ""))
                j++;
            const w = src.slice(i, j);
            toks.push({ t: KEYWORDS.has(w) ? "kw" : "id", v: w, ...start });
            adv(j - i);
        }
        else {
            const two = src.slice(i, i + 2);
            if (PUNCT3.includes(two)) {
                toks.push({ t: "p", v: two, ...start });
                adv(2);
            }
            else if ("+-*/%<>=!&|^(){},;:".includes(c)) {
                toks.push({ t: "p", v: c, ...start });
                adv();
            }
            else
                throw new ForgeError(`unexpected character '${c}'`, line, col);
        }
    }
    toks.push({ t: "eof", v: "", line, col });
    return toks;
}
// ---------- parser ----------
const BIN_PREC = {
    "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 3, ">": 3, "<=": 3, ">=": 3, "|": 4, "^": 5, "&": 6, "<<": 7, ">>": 7, "+": 8, "-": 8, "*": 9, "/": 9, "%": 9,
};
class Parser {
    constructor(toks) {
        this.toks = toks;
        this.p = 0;
    }
    get cur() { return this.toks[this.p]; }
    err(msg, t = this.cur) { throw new ForgeError(msg, t.line, t.col); }
    is(v) { return (this.cur.t === "p" || this.cur.t === "kw") && this.cur.v === v; }
    eat(v) { if (this.is(v)) {
        this.p++;
        return true;
    } return false; }
    expect(v) { if (!this.eat(v))
        this.err(`expected '${v}' but found '${this.cur.v || "end of file"}'`); }
    ident() { if (this.cur.t !== "id")
        this.err(`expected a name but found '${this.cur.v || "end of file"}'`); return this.toks[this.p++].v; }
    type() { const t = this.cur; const n = this.ident(); if (n !== "i32" && n !== "f64")
        this.err(`unknown type '${n}' (use i32 or f64)`, t); return n; }
    program() {
        const fns = [];
        while (this.cur.t !== "eof")
            fns.push(this.fn());
        return fns;
    }
    fn() {
        const start = this.cur;
        this.expect("fn");
        const name = this.ident();
        this.expect("(");
        const params = [];
        if (!this.is(")")) {
            do {
                const n = this.ident();
                this.expect(":");
                params.push({ name: n, ty: this.type() });
            } while (this.eat(","));
        }
        this.expect(")");
        const ret = this.eat("->") ? this.type() : null;
        return { line: start.line, col: start.col, name, params, ret, body: this.block() };
    }
    block() {
        this.expect("{");
        const out = [];
        while (!this.is("}")) {
            if (this.cur.t === "eof")
                this.err("missing '}'");
            out.push(this.stmt());
        }
        this.expect("}");
        return out;
    }
    stmt() {
        const t = this.cur;
        const pos = { line: t.line, col: t.col };
        if (this.eat("let")) {
            const name = this.ident();
            const ty = this.eat(":") ? this.type() : null;
            this.expect("=");
            const init = this.expr();
            this.expect(";");
            return { k: "let", name, ty, init, ...pos };
        }
        if (this.eat("if")) {
            const cond = this.expr();
            const then = this.block();
            let els = null;
            if (this.eat("else"))
                els = this.is("if") ? [this.stmt()] : this.block();
            return { k: "if", cond, then, els, ...pos };
        }
        if (this.eat("while")) {
            const cond = this.expr();
            return { k: "while", cond, body: this.block(), ...pos };
        }
        if (this.eat("return")) {
            const e = this.is(";") ? null : this.expr();
            this.expect(";");
            return { k: "return", e, ...pos };
        }
        if (t.t === "id" && this.toks[this.p + 1].v === "=" && this.toks[this.p + 1].t === "p") {
            const name = this.ident();
            this.expect("=");
            const e = this.expr();
            this.expect(";");
            return { k: "assign", name, e, ...pos };
        }
        const e = this.expr();
        this.expect(";");
        return { k: "expr", e, ...pos };
    }
    expr(minPrec = 1) {
        let l = this.unary();
        for (;;) {
            const t = this.cur;
            const prec = t.t === "p" ? BIN_PREC[t.v] : undefined;
            if (prec === undefined || prec < minPrec)
                return l;
            this.p++;
            const r = this.expr(prec + 1);
            l = { k: "bin", op: t.v, l, r, line: t.line, col: t.col };
        }
    }
    unary() {
        const t = this.cur;
        if (this.eat("-")) {
            const e = this.unary();
            if (e.k === "num")
                return { ...e, v: -e.v, line: t.line, col: t.col };
            return { k: "un", op: "-", e, line: t.line, col: t.col };
        }
        if (this.eat("!"))
            return { k: "un", op: "!", e: this.unary(), line: t.line, col: t.col };
        let e = this.primary();
        while (this.is("as")) {
            const at = this.cur;
            this.p++;
            e = { k: "cast", e, to: this.type(), line: at.line, col: at.col };
        }
        return e;
    }
    primary() {
        const t = this.cur;
        const pos = { line: t.line, col: t.col };
        if (t.t === "num") {
            this.p++;
            const float = /[.eE]/.test(t.v);
            const v = Number(t.v);
            if (!float && v > 2147483648)
                this.err(`integer literal ${t.v} does not fit in i32`, t);
            return { k: "num", v, float, ...pos };
        }
        if (this.eat("(")) {
            const e = this.expr();
            this.expect(")");
            return e;
        }
        if (t.t === "id") {
            this.p++;
            if (this.eat("(")) {
                const args = [];
                if (!this.is(")")) {
                    do
                        args.push(this.expr());
                    while (this.eat(","));
                }
                this.expect(")");
                return { k: "call", name: t.v, args, ...pos };
            }
            return { k: "var", name: t.v, ...pos };
        }
        return this.err(`unexpected '${t.v || "end of file"}'`);
    }
}
// ---------- code generation ----------
const BUILTINS = {
    load_i32: { params: ["i32"], ret: "i32", op: "i32.load" },
    load_f64: { params: ["i32"], ret: "f64", op: "f64.load" },
    store_i32: { params: ["i32", "i32"], ret: null, op: "i32.store" },
    store_f64: { params: ["i32", "f64"], ret: null, op: "f64.store" },
    sqrt: { params: ["f64"], ret: "f64", op: "f64.sqrt" },
    abs: { params: ["f64"], ret: "f64", op: "f64.abs" },
    floor: { params: ["f64"], ret: "f64", op: "f64.floor" },
};
const I32_ARITH = { "+": "i32.add", "-": "i32.sub", "*": "i32.mul", "/": "i32.div_s", "%": "i32.rem_s", "&": "i32.and", "|": "i32.or", "^": "i32.xor", "<<": "i32.shl", ">>": "i32.shr_s" };
const F64_ARITH = { "+": "f64.add", "-": "f64.sub", "*": "f64.mul", "/": "f64.div" };
const I32_CMP = { "==": "i32.eq", "!=": "i32.ne", "<": "i32.lt_s", ">": "i32.gt_s", "<=": "i32.le_s", ">=": "i32.ge_s" };
const F64_CMP = { "==": "f64.eq", "!=": "f64.ne", "<": "f64.lt", ">": "f64.gt", "<=": "f64.le", ">=": "f64.ge" };
export const MEMORY_PAGES = 16; // 1 MiB
function alwaysReturns(body) {
    const last = body[body.length - 1];
    if (!last)
        return false;
    if (last.k === "return")
        return true;
    if (last.k === "if" && last.els)
        return alwaysReturns(last.then) && alwaysReturns(last.els);
    return false;
}
class FnGen {
    constructor(fn, sigs) {
        this.fn = fn;
        this.sigs = sigs;
        this.instrs = [];
        this.locals = [];
        this.names = [];
        this.scopes = [new Map()];
        for (const p of fn.params) {
            if (this.scopes[0].has(p.name))
                throw new ForgeError(`duplicate parameter '${p.name}'`, fn.line, fn.col);
            this.scopes[0].set(p.name, { idx: this.scopes[0].size, ty: p.ty });
            this.names.push(p.name);
        }
    }
    emit(op, line, extra = {}) { this.instrs.push({ op, line, ...extra }); }
    lookup(name, pos) {
        for (let i = this.scopes.length - 1; i >= 0; i--) {
            const v = this.scopes[i].get(name);
            if (v)
                return v;
        }
        throw new ForgeError(`unknown variable '${name}'`, pos.line, pos.col);
    }
    gen() {
        this.stmts(this.fn.body);
        if (this.fn.ret) {
            if (!alwaysReturns(this.fn.body))
                throw new ForgeError(`function '${this.fn.name}' must return ${this.fn.ret} on every path (end it with a return)`, this.fn.line, this.fn.col);
            this.emit("unreachable", this.fn.line);
        }
        this.emit("end", this.fn.line);
        return { name: this.fn.name, params: this.fn.params.map((p) => p.ty), result: this.fn.ret, locals: this.locals, instrs: this.instrs, names: this.names };
    }
    stmts(list) {
        this.scopes.push(new Map());
        for (const s of list)
            this.stmt(s);
        this.scopes.pop();
    }
    need(got, want, pos, what) {
        if (got !== want)
            throw new ForgeError(`${what} should be ${want} but is ${got ?? "nothing"}${want === "f64" && got === "i32" ? " (write 1.0 for a float, or use 'as f64')" : got === "f64" && want === "i32" ? " (use 'as i32' to convert)" : ""}`, pos.line, pos.col);
    }
    stmt(s) {
        switch (s.k) {
            case "let": {
                const ty = this.expr(s.init);
                if (ty === null)
                    throw new ForgeError("this expression has no value", s.init.line, s.init.col);
                if (s.ty)
                    this.need(ty, s.ty, s.init, `value for '${s.name}'`);
                const scope = this.scopes[this.scopes.length - 1];
                if (scope.has(s.name))
                    throw new ForgeError(`'${s.name}' is already declared in this block`, s.line, s.col);
                const idx = this.fn.params.length + this.locals.length;
                this.locals.push(ty);
                this.names.push(s.name);
                scope.set(s.name, { idx, ty });
                this.emit("local.set", s.line, { a: idx });
                break;
            }
            case "assign": {
                const v = this.lookup(s.name, s);
                this.need(this.expr(s.e), v.ty, s.e, `value assigned to '${s.name}'`);
                this.emit("local.set", s.line, { a: v.idx });
                break;
            }
            case "if": {
                this.need(this.expr(s.cond), "i32", s.cond, "if condition");
                this.emit("if", s.line, { bt: null });
                this.stmts(s.then);
                if (s.els) {
                    this.emit("else", s.line);
                    this.stmts(s.els);
                }
                this.emit("end", s.line);
                break;
            }
            case "while": {
                this.emit("block", s.line, { bt: null });
                this.emit("loop", s.line, { bt: null });
                this.need(this.expr(s.cond), "i32", s.cond, "while condition");
                this.emit("i32.eqz", s.line);
                this.emit("br_if", s.line, { a: 1 });
                this.stmts(s.body);
                this.emit("br", s.line, { a: 0 });
                this.emit("end", s.line);
                this.emit("end", s.line);
                break;
            }
            case "return": {
                if (this.fn.ret) {
                    if (!s.e)
                        throw new ForgeError(`'${this.fn.name}' must return a ${this.fn.ret}`, s.line, s.col);
                    this.need(this.expr(s.e), this.fn.ret, s.e, "returned value");
                }
                else if (s.e)
                    throw new ForgeError(`'${this.fn.name}' returns nothing, so 'return' takes no value`, s.line, s.col);
                this.emit("return", s.line);
                break;
            }
            case "expr": {
                const t = this.expr(s.e);
                if (t !== null)
                    this.emit("drop", s.line);
                break;
            }
        }
    }
    expr(e) {
        switch (e.k) {
            case "num":
                if (e.float) {
                    this.emit("f64.const", e.line, { a: e.v });
                    return "f64";
                }
                if (e.v > 2147483647 || e.v < -2147483648)
                    throw new ForgeError(`integer literal ${e.v} does not fit in i32`, e.line, e.col);
                this.emit("i32.const", e.line, { a: e.v });
                return "i32";
            case "var": {
                const v = this.lookup(e.name, e);
                this.emit("local.get", e.line, { a: v.idx });
                return v.ty;
            }
            case "un": {
                if (e.op === "!") {
                    this.need(this.expr(e.e), "i32", e.e, "operand of '!'");
                    this.emit("i32.eqz", e.line);
                    return "i32";
                }
                // negation: i32 needs 0 first, so inspect the type before emitting
                const mark = this.instrs.length;
                const t = this.expr(e.e);
                if (t === "f64") {
                    this.emit("f64.neg", e.line);
                    return "f64";
                }
                if (t === "i32") {
                    const body = this.instrs.splice(mark);
                    this.emit("i32.const", e.line, { a: 0 });
                    this.instrs.push(...body);
                    this.emit("i32.sub", e.line);
                    return "i32";
                }
                throw new ForgeError("cannot negate a value-less expression", e.line, e.col);
            }
            case "cast": {
                const t = this.expr(e.e);
                if (t === null)
                    throw new ForgeError("cannot convert a value-less expression", e.line, e.col);
                if (t === e.to)
                    return t;
                this.emit(e.to === "f64" ? "f64.convert_i32_s" : "i32.trunc_f64_s", e.line);
                return e.to;
            }
            case "call": {
                const b = BUILTINS[e.name];
                const sig = b ?? this.sigs.get(e.name);
                if (!sig)
                    throw new ForgeError(`unknown function '${e.name}'`, e.line, e.col);
                if (e.args.length !== sig.params.length)
                    throw new ForgeError(`'${e.name}' takes ${sig.params.length} argument(s) but got ${e.args.length}`, e.line, e.col);
                e.args.forEach((a, i) => this.need(this.expr(a), sig.params[i], a, `argument ${i + 1} of '${e.name}'`));
                if (b)
                    this.emit(b.op, e.line, b.op.includes("load") || b.op.includes("store") ? { a: b.op.startsWith("i32") ? 2 : 3, b: 0 } : {});
                else
                    this.emit("call", e.line, { a: this.sigs.get(e.name).idx });
                return sig.ret;
            }
            case "bin": {
                if (e.op === "&&" || e.op === "||") {
                    this.need(this.expr(e.l), "i32", e.l, `left side of '${e.op}'`);
                    this.emit("if", e.line, { bt: "i32" });
                    if (e.op === "&&") {
                        this.need(this.expr(e.r), "i32", e.r, "right side of '&&'");
                        this.emit("i32.eqz", e.line);
                        this.emit("i32.eqz", e.line);
                        this.emit("else", e.line);
                        this.emit("i32.const", e.line, { a: 0 });
                    }
                    else {
                        this.emit("i32.const", e.line, { a: 1 });
                        this.emit("else", e.line);
                        this.need(this.expr(e.r), "i32", e.r, "right side of '||'");
                        this.emit("i32.eqz", e.line);
                        this.emit("i32.eqz", e.line);
                    }
                    this.emit("end", e.line);
                    return "i32";
                }
                const lt = this.expr(e.l);
                const rt = this.expr(e.r);
                if (lt === null || rt === null)
                    throw new ForgeError(`operand of '${e.op}' has no value`, e.line, e.col);
                if (lt !== rt)
                    throw new ForgeError(`'${e.op}' needs matching types but got ${lt} and ${rt}${lt === "i32" ? " (use 'as f64' on the integer, or write a float literal like 1.0)" : " (use 'as f64' on the integer side)"}`, e.line, e.col);
                if (e.op in I32_CMP) {
                    this.emit(lt === "i32" ? I32_CMP[e.op] : F64_CMP[e.op], e.line);
                    return "i32";
                }
                if (lt === "f64") {
                    const op = F64_ARITH[e.op];
                    if (!op)
                        throw new ForgeError(`'${e.op}' only works on i32`, e.line, e.col);
                    this.emit(op, e.line);
                    return "f64";
                }
                this.emit(I32_ARITH[e.op], e.line);
                return "i32";
            }
        }
    }
}
export function compile(src) {
    const fns = new Parser(lex(src)).program();
    if (fns.length === 0)
        throw new ForgeError("write at least one function, e.g. fn answer() -> i32 { return 42; }", 1, 1);
    const sigs = new Map();
    fns.forEach((f, idx) => {
        if (sigs.has(f.name))
            throw new ForgeError(`function '${f.name}' is defined twice`, f.line, f.col);
        if (BUILTINS[f.name])
            throw new ForgeError(`'${f.name}' is a built-in name`, f.line, f.col);
        sigs.set(f.name, { idx, params: f.params.map((p) => p.ty), ret: f.ret });
    });
    const defs = fns.map((f) => new FnGen(f, sigs).gen());
    const module = { funcs: defs, memoryPages: MEMORY_PAGES };
    return {
        bytes: encodeModule(module),
        module,
        funcs: fns.map((f, i) => ({ name: f.name, params: f.params, ret: f.ret, instrs: defs[i].instrs, line: f.line, localNames: defs[i].names })),
    };
}
