// name -> [opcode, immediate kind]
const OPS = {
    unreachable: [0x00, ""], nop: [0x01, ""],
    block: [0x02, "bt"], loop: [0x03, "bt"], if: [0x04, "bt"], else: [0x05, ""], end: [0x0b, ""],
    br: [0x0c, "u"], br_if: [0x0d, "u"], return: [0x0f, ""], call: [0x10, "u"], drop: [0x1a, ""],
    "local.get": [0x20, "u"], "local.set": [0x21, "u"], "local.tee": [0x22, "u"],
    "i32.load": [0x28, "mem"], "f64.load": [0x2b, "mem"], "i32.store": [0x36, "mem"], "f64.store": [0x39, "mem"],
    "i32.const": [0x41, "i32"], "f64.const": [0x44, "f64"],
    "i32.eqz": [0x45, ""], "i32.eq": [0x46, ""], "i32.ne": [0x47, ""], "i32.lt_s": [0x48, ""], "i32.gt_s": [0x4a, ""],
    "i32.le_s": [0x4c, ""], "i32.ge_s": [0x4e, ""],
    "f64.eq": [0x61, ""], "f64.ne": [0x62, ""], "f64.lt": [0x63, ""], "f64.gt": [0x64, ""], "f64.le": [0x65, ""], "f64.ge": [0x66, ""],
    "i32.add": [0x6a, ""], "i32.sub": [0x6b, ""], "i32.mul": [0x6c, ""], "i32.div_s": [0x6d, ""], "i32.rem_s": [0x6f, ""],
    "i32.and": [0x71, ""], "i32.or": [0x72, ""], "i32.xor": [0x73, ""], "i32.shl": [0x74, ""], "i32.shr_s": [0x75, ""],
    "f64.abs": [0x99, ""], "f64.neg": [0x9a, ""], "f64.floor": [0x9c, ""], "f64.sqrt": [0x9f, ""],
    "f64.add": [0xa0, ""], "f64.sub": [0xa1, ""], "f64.mul": [0xa2, ""], "f64.div": [0xa3, ""],
    "i32.trunc_f64_s": [0xaa, ""], "f64.convert_i32_s": [0xb7, ""],
};
const BY_CODE = new Map(Object.entries(OPS).map(([n, [c]]) => [c, n]));
const VT_CODE = { i32: 0x7f, f64: 0x7c };
export function uleb(n) {
    const out = [];
    do {
        let b = n & 0x7f;
        n >>>= 7;
        if (n !== 0)
            b |= 0x80;
        out.push(b);
    } while (n !== 0);
    return out;
}
export function sleb(n) {
    const out = [];
    n = n | 0;
    for (;;) {
        const b = n & 0x7f;
        n >>= 7;
        if ((n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0)) {
            out.push(b);
            return out;
        }
        out.push(b | 0x80);
    }
}
function str(s) {
    const bytes = Array.from(new TextEncoder().encode(s));
    return [...uleb(bytes.length), ...bytes];
}
function vec(items) {
    return [...uleb(items.length), ...items.flat()];
}
function section(id, body) {
    return [id, ...uleb(body.length), ...body];
}
export function encodeInstr(i) {
    const spec = OPS[i.op];
    if (!spec)
        throw new Error("unknown op " + i.op);
    const [code, kind] = spec;
    const out = [code];
    switch (kind) {
        case "bt":
            out.push(i.bt ? VT_CODE[i.bt] : 0x40);
            break;
        case "u":
            out.push(...uleb(i.a));
            break;
        case "mem":
            out.push(...uleb(i.a), ...uleb(i.b ?? 0));
            break;
        case "i32":
            out.push(...sleb(i.a));
            break;
        case "f64": {
            const buf = new DataView(new ArrayBuffer(8));
            buf.setFloat64(0, i.a, true);
            for (let k = 0; k < 8; k++)
                out.push(buf.getUint8(k));
            break;
        }
    }
    return out;
}
export function encodeModule(m) {
    const typeKey = (f) => f.params.join(",") + "->" + (f.result ?? "");
    const types = [];
    const typeIdx = new Map();
    for (const f of m.funcs) {
        const k = typeKey(f);
        if (!typeIdx.has(k)) {
            typeIdx.set(k, types.length);
            types.push(f);
        }
    }
    const typeSec = vec(types.map((f) => [0x60, ...vec(f.params.map((p) => [VT_CODE[p]])), ...vec(f.result ? [[VT_CODE[f.result]]] : [])]));
    const funcSec = vec(m.funcs.map((f) => uleb(typeIdx.get(typeKey(f)))));
    const memSec = vec([[0x00, ...uleb(m.memoryPages)]]);
    const exportSec = vec([
        ...m.funcs.map((f, i) => [...str(f.name), 0x00, ...uleb(i)]),
        [...str("memory"), 0x02, 0x00],
    ]);
    const codeSec = vec(m.funcs.map((f) => {
        const runs = [];
        for (const l of f.locals) {
            const last = runs[runs.length - 1];
            if (last && last[1] === VT_CODE[l])
                last[0]++;
            else
                runs.push([1, VT_CODE[l]]);
        }
        const body = [...vec(runs.map(([n, t]) => [...uleb(n), t])), ...f.instrs.flatMap(encodeInstr)];
        return [...uleb(body.length), ...body];
    }));
    return new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        ...section(1, typeSec), ...section(3, funcSec), ...section(5, memSec), ...section(7, exportSec), ...section(10, codeSec),
    ]);
}
class Reader {
    constructor(b) {
        this.b = b;
        this.p = 0;
    }
    byte() { if (this.p >= this.b.length)
        throw new Error("unexpected end of module"); return this.b[this.p++]; }
    u() { let r = 0, s = 0, x; do {
        x = this.byte();
        r |= (x & 0x7f) << s;
        s += 7;
    } while (x & 0x80); return r >>> 0; }
    s() { let r = 0, s = 0, x; do {
        x = this.byte();
        r |= (x & 0x7f) << s;
        s += 7;
    } while (x & 0x80); if (s < 32 && (x & 0x40))
        r |= -1 << s; return r | 0; }
    f64() { const dv = new DataView(this.b.buffer, this.b.byteOffset + this.p, 8); this.p += 8; return dv.getFloat64(0, true); }
    str() { const n = this.u(); const s = new TextDecoder().decode(this.b.subarray(this.p, this.p + n)); this.p += n; return s; }
}
const vtOf = (c) => { if (c === 0x7f)
    return "i32"; if (c === 0x7c)
    return "f64"; throw new Error("bad value type " + c); };
export function decodeModule(bytes) {
    const r = new Reader(bytes);
    const magic = [r.byte(), r.byte(), r.byte(), r.byte(), r.byte(), r.byte(), r.byte(), r.byte()];
    if (magic.join() !== "0,97,115,109,1,0,0,0")
        throw new Error("not a wasm module");
    const types = [];
    const funcTypes = [];
    const exportNames = new Map();
    let memoryPages = 0;
    const bodies = [];
    while (r.p < bytes.length) {
        const id = r.byte();
        const size = r.u();
        const end = r.p + size;
        if (id === 1) {
            for (let n = r.u(); n > 0; n--) {
                if (r.byte() !== 0x60)
                    throw new Error("bad func type");
                const params = [];
                for (let k = r.u(); k > 0; k--)
                    params.push(vtOf(r.byte()));
                const res = [];
                for (let k = r.u(); k > 0; k--)
                    res.push(vtOf(r.byte()));
                types.push({ params, result: res[0] ?? null });
            }
        }
        else if (id === 3) {
            for (let n = r.u(); n > 0; n--)
                funcTypes.push(r.u());
        }
        else if (id === 5) {
            for (let n = r.u(); n > 0; n--) {
                const flag = r.byte();
                memoryPages = r.u();
                if (flag & 1)
                    r.u();
            }
        }
        else if (id === 7) {
            for (let n = r.u(); n > 0; n--) {
                const name = r.str();
                const kind = r.byte();
                const idx = r.u();
                if (kind === 0)
                    exportNames.set(idx, name);
            }
        }
        else if (id === 10) {
            for (let fi = 0, n = r.u(); fi < n; fi++) {
                const size2 = r.u();
                const fend = r.p + size2;
                const locals = [];
                for (let k = r.u(); k > 0; k--) {
                    const cnt = r.u();
                    const t = vtOf(r.byte());
                    for (let j = 0; j < cnt; j++)
                        locals.push(t);
                }
                const bodyStart = r.p;
                const instrs = [];
                while (r.p < fend) {
                    const off = r.p - bodyStart;
                    const code = r.byte();
                    const op = BY_CODE.get(code);
                    if (!op)
                        throw new Error("unsupported opcode 0x" + code.toString(16));
                    const kind = OPS[op][1];
                    const ins = { op, off };
                    if (kind === "bt") {
                        const t = r.byte();
                        ins.bt = t === 0x40 ? null : vtOf(t);
                    }
                    else if (kind === "u")
                        ins.a = r.u();
                    else if (kind === "mem") {
                        ins.a = r.u();
                        ins.b = r.u();
                    }
                    else if (kind === "i32")
                        ins.a = r.s();
                    else if (kind === "f64")
                        ins.a = r.f64();
                    instrs.push(ins);
                }
                const t = types[funcTypes[fi]];
                const endOf = new Map();
                const elseOf = new Map();
                const open = [];
                instrs.forEach((ins, i) => {
                    if (ins.op === "block" || ins.op === "loop" || ins.op === "if")
                        open.push(i);
                    else if (ins.op === "else") {
                        const o = open[open.length - 1];
                        elseOf.set(o, i);
                    }
                    else if (ins.op === "end") {
                        const o = open.pop();
                        if (o !== undefined) {
                            endOf.set(o, i);
                            const e = elseOf.get(o);
                            if (e !== undefined)
                                endOf.set(e, i);
                        }
                    }
                });
                bodies.push({ name: exportNames.get(fi) ?? "func" + fi, params: t.params, result: t.result, locals, instrs, endOf, elseOf });
                r.p = fend;
            }
        }
        r.p = end;
    }
    bodies.forEach((f, i) => { f.name = exportNames.get(i) ?? f.name; });
    return { funcs: bodies, memoryPages };
}
// ---------- text format ----------
export function instrText(i) {
    switch (i.op) {
        case "block":
        case "loop":
        case "if": return i.bt ? `${i.op} (result ${i.bt})` : i.op;
        case "i32.load":
        case "f64.load":
        case "i32.store":
        case "f64.store": return i.b ? `${i.op} offset=${i.b}` : i.op;
        case "i32.const":
        case "f64.const": return `${i.op} ${Number.isInteger(i.a) && i.op === "f64.const" ? i.a.toFixed(1) : i.a}`;
        case "br":
        case "br_if":
        case "call":
        case "local.get":
        case "local.set":
        case "local.tee": return `${i.op} ${i.a}`;
        default: return i.op;
    }
}
export function indentLevels(instrs) {
    const out = [];
    let d = 1;
    for (const i of instrs) {
        if (i.op === "end" || i.op === "else")
            d--;
        out.push(d);
        if (i.op === "block" || i.op === "loop" || i.op === "if" || i.op === "else")
            d++;
    }
    return out;
}
export function toWat(m) {
    const lines = ["(module", `  (memory (export "memory") ${m.memoryPages})`];
    for (const f of m.funcs) {
        const params = f.params.map((p, i) => ` (param $${i} ${p})`).join("");
        lines.push(`  (func $${f.name} (export "${f.name}")${params}${f.result ? ` (result ${f.result})` : ""}`);
        if (f.locals.length)
            lines.push(`    (local ${f.locals.join(" ")})`);
        const lv = indentLevels(f.instrs);
        f.instrs.forEach((ins, k) => { if (k === f.instrs.length - 1)
            return; lines.push("  ".repeat(lv[k] + 1) + instrText(ins)); });
        lines.push("  )");
    }
    lines.push(")");
    return lines.join("\n");
}
