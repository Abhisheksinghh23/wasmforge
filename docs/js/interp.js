export class Trap extends Error {
}
const MAX_DEPTH = 256;
export class Machine {
    constructor(mod, fi, args) {
        this.mod = mod;
        this.stack = [];
        this.frames = [];
        this.done = false;
        this.result = null;
        this.trap = null;
        this.steps = 0;
        this.lastWrite = null;
        this.memory = new Uint8Array(mod.memoryPages * 65536);
        this.dv = new DataView(this.memory.buffer);
        const f = mod.funcs[fi];
        if (args.length !== f.params.length)
            throw new Error(`expected ${f.params.length} argument(s)`);
        this.pushFrame(fi, args.map((v, i) => ({ t: f.params[i], v: f.params[i] === "i32" ? v | 0 : v })));
    }
    get frame() { return this.frames[this.frames.length - 1]; }
    pushFrame(fi, args) {
        if (this.frames.length >= MAX_DEPTH)
            throw new Trap("call stack exhausted");
        const func = this.mod.funcs[fi];
        const locals = [...args, ...func.locals.map((t) => ({ t, v: 0 }))];
        const base = this.stack.length;
        this.frames.push({ func, fi, pc: 0, locals, labels: [{ kind: "func", start: 0, end: func.instrs.length - 1, height: base, arity: func.result ? 1 : 0 }], base });
    }
    pop() { const v = this.stack.pop(); if (!v)
        throw new Trap("stack underflow"); return v; }
    push(t, v) { this.stack.push({ t, v: t === "i32" ? v | 0 : v }); }
    ea(size) {
        const a = this.pop().v >>> 0;
        if (a + size > this.memory.length)
            throw new Trap("out of bounds memory access at address " + a);
        return a;
    }
    ret() {
        const f = this.frame;
        const n = f.func.result ? 1 : 0;
        const vals = this.stack.splice(this.stack.length - n, n);
        this.stack.length = f.base;
        this.frames.pop();
        if (this.frames.length === 0) {
            this.done = true;
            this.result = vals[0] ?? null;
            return;
        }
        this.stack.push(...vals);
    }
    branch(depth) {
        const f = this.frame;
        const idx = f.labels.length - 1 - depth;
        const lab = f.labels[idx];
        if (lab.kind === "func")
            return this.ret();
        if (lab.kind === "loop") {
            this.stack.length = lab.height;
            f.labels.length = idx + 1;
            f.pc = lab.start + 1;
        }
        else {
            const vals = this.stack.splice(this.stack.length - lab.arity, lab.arity);
            this.stack.length = lab.height;
            this.stack.push(...vals);
            f.labels.length = idx;
            f.pc = lab.end + 1;
        }
    }
    /** Execute one instruction. Returns false when finished or trapped. */
    step() {
        if (this.done || this.trap)
            return false;
        this.lastWrite = null;
        try {
            this.exec();
            this.steps++;
        }
        catch (e) {
            if (e instanceof Trap) {
                this.trap = e.message;
                return false;
            }
            throw e;
        }
        return !this.done;
    }
    run(maxSteps = 5000000) {
        let n = 0;
        while (this.step())
            if (++n >= maxSteps) {
                this.trap = "step limit reached (possible infinite loop)";
                return false;
            }
        return this.done;
    }
    bin(t, fn) { const b = this.pop().v, a = this.pop().v; this.push(t, fn(a, b)); }
    cmp(fn) { const b = this.pop().v, a = this.pop().v; this.push("i32", fn(a, b) ? 1 : 0); }
    exec() {
        const f = this.frame;
        const ins = f.func.instrs[f.pc];
        const { endOf, elseOf } = f.func;
        switch (ins.op) {
            case "nop": break;
            case "unreachable": throw new Trap("unreachable executed");
            case "block":
                f.labels.push({ kind: "block", start: f.pc, end: endOf.get(f.pc), height: this.stack.length, arity: ins.bt ? 1 : 0 });
                break;
            case "loop":
                f.labels.push({ kind: "loop", start: f.pc, end: endOf.get(f.pc), height: this.stack.length, arity: 0 });
                break;
            case "if": {
                const c = this.pop().v;
                f.labels.push({ kind: "if", start: f.pc, end: endOf.get(f.pc), height: this.stack.length, arity: ins.bt ? 1 : 0 });
                if (!c) {
                    const e = elseOf.get(f.pc);
                    f.pc = e !== undefined ? e + 1 : endOf.get(f.pc);
                    return;
                }
                break;
            }
            case "else":
                f.pc = endOf.get(f.pc);
                return;
            case "end": {
                const lab = f.labels.pop();
                if (lab.kind === "func") {
                    f.labels.push(lab);
                    return this.ret();
                }
                break;
            }
            case "br": return this.branch(ins.a);
            case "br_if":
                if (this.pop().v)
                    return this.branch(ins.a);
                break;
            case "return": return this.ret();
            case "call": {
                const callee = this.mod.funcs[ins.a];
                const args = this.stack.splice(this.stack.length - callee.params.length, callee.params.length);
                f.pc++;
                this.pushFrame(ins.a, args);
                return;
            }
            case "drop":
                this.pop();
                break;
            case "local.get": {
                const l = f.locals[ins.a];
                this.push(l.t, l.v);
                break;
            }
            case "local.set":
                f.locals[ins.a].v = this.pop().v;
                break;
            case "local.tee": {
                const v = this.stack[this.stack.length - 1];
                f.locals[ins.a].v = v.v;
                break;
            }
            case "i32.const":
                this.push("i32", ins.a);
                break;
            case "f64.const":
                this.push("f64", ins.a);
                break;
            case "i32.load": {
                const a = this.ea(4);
                this.push("i32", this.dv.getInt32(a, true));
                break;
            }
            case "f64.load": {
                const a = this.ea(8);
                this.push("f64", this.dv.getFloat64(a, true));
                break;
            }
            case "i32.store": {
                const v = this.pop().v;
                const a = this.ea(4);
                this.dv.setInt32(a, v, true);
                this.lastWrite = { addr: a, len: 4 };
                break;
            }
            case "f64.store": {
                const v = this.pop().v;
                const a = this.ea(8);
                this.dv.setFloat64(a, v, true);
                this.lastWrite = { addr: a, len: 8 };
                break;
            }
            case "i32.eqz": {
                const a = this.pop().v;
                this.push("i32", a === 0 ? 1 : 0);
                break;
            }
            case "i32.eq":
                this.cmp((a, b) => a === b);
                break;
            case "i32.ne":
                this.cmp((a, b) => a !== b);
                break;
            case "i32.lt_s":
                this.cmp((a, b) => a < b);
                break;
            case "i32.gt_s":
                this.cmp((a, b) => a > b);
                break;
            case "i32.le_s":
                this.cmp((a, b) => a <= b);
                break;
            case "i32.ge_s":
                this.cmp((a, b) => a >= b);
                break;
            case "f64.eq":
                this.cmp((a, b) => a === b);
                break;
            case "f64.ne":
                this.cmp((a, b) => a !== b);
                break;
            case "f64.lt":
                this.cmp((a, b) => a < b);
                break;
            case "f64.gt":
                this.cmp((a, b) => a > b);
                break;
            case "f64.le":
                this.cmp((a, b) => a <= b);
                break;
            case "f64.ge":
                this.cmp((a, b) => a >= b);
                break;
            case "i32.add":
                this.bin("i32", (a, b) => a + b);
                break;
            case "i32.sub":
                this.bin("i32", (a, b) => a - b);
                break;
            case "i32.mul":
                this.bin("i32", (a, b) => Math.imul(a, b));
                break;
            case "i32.div_s":
                this.bin("i32", (a, b) => {
                    if (b === 0)
                        throw new Trap("integer divide by zero");
                    if (a === -2147483648 && b === -1)
                        throw new Trap("integer overflow");
                    return Math.trunc(a / b);
                });
                break;
            case "i32.rem_s":
                this.bin("i32", (a, b) => { if (b === 0)
                    throw new Trap("integer divide by zero"); return a % b; });
                break;
            case "i32.and":
                this.bin("i32", (a, b) => a & b);
                break;
            case "i32.or":
                this.bin("i32", (a, b) => a | b);
                break;
            case "i32.xor":
                this.bin("i32", (a, b) => a ^ b);
                break;
            case "i32.shl":
                this.bin("i32", (a, b) => a << (b & 31));
                break;
            case "i32.shr_s":
                this.bin("i32", (a, b) => a >> (b & 31));
                break;
            case "f64.add":
                this.bin("f64", (a, b) => a + b);
                break;
            case "f64.sub":
                this.bin("f64", (a, b) => a - b);
                break;
            case "f64.mul":
                this.bin("f64", (a, b) => a * b);
                break;
            case "f64.div":
                this.bin("f64", (a, b) => a / b);
                break;
            case "f64.abs":
                this.push("f64", Math.abs(this.pop().v));
                break;
            case "f64.neg":
                this.push("f64", -this.pop().v);
                break;
            case "f64.floor":
                this.push("f64", Math.floor(this.pop().v));
                break;
            case "f64.sqrt":
                this.push("f64", Math.sqrt(this.pop().v));
                break;
            case "i32.trunc_f64_s": {
                const v = this.pop().v;
                if (Number.isNaN(v))
                    throw new Trap("invalid conversion to integer");
                if (v <= -2147483649 || v >= 2147483648)
                    throw new Trap("integer overflow");
                this.push("i32", Math.trunc(v));
                break;
            }
            case "f64.convert_i32_s":
                this.push("f64", this.pop().v);
                break;
            default: throw new Trap("unsupported instruction " + ins.op);
        }
        f.pc++;
    }
}
