import { compile, ForgeError } from "./lang.js";
import { decodeModule, instrText, indentLevels, toWat } from "./wasm.js";
import { Machine } from "./interp.js";
import { EXAMPLES } from "./examples.js";
const $ = (id) => document.getElementById(id);
const W = 480, H = 320, HOME = { cx: -0.6, cy: 0, scale: 3.2 / 480 };
let compiled = null;
let decoded = null;
let exportsObj = null;
let view = { ...HOME };
let machine = null;
let playTimer;
let prevLocals = [];
const source = $("source");
const status = $("status");
const errorBox = $("error");
// ---------- compile ----------
async function doCompile() {
    stopPlay();
    errorBox.hidden = true;
    try {
        compiled = compile(source.value);
        decoded = decodeModule(compiled.bytes);
        const inst = (await WebAssembly.instantiate(compiled.bytes, {}));
        exportsObj = inst.instance.exports;
    }
    catch (e) {
        compiled = null;
        decoded = null;
        exportsObj = null;
        const msg = e instanceof ForgeError ? e.message : "Could not compile: " + e.message;
        errorBox.textContent = msg;
        errorBox.hidden = false;
        status.textContent = "Compile failed";
        status.className = "status bad";
        if (e instanceof ForgeError) {
            const lines = source.value.split("\n");
            let pos = 0;
            for (let i = 0; i < e.line - 1; i++)
                pos += lines[i].length + 1;
            source.setSelectionRange(pos, pos + (lines[e.line - 1]?.length ?? 0));
        }
        return false;
    }
    const n = compiled.funcs.reduce((s, f) => s + f.instrs.length, 0);
    status.textContent = `Compiled ${compiled.funcs.length} function(s), ${n} instructions, ${compiled.bytes.length} bytes of WebAssembly`;
    status.className = "status ok";
    $("wat").textContent = toWat(decoded);
    const sel = $("dbg-fn");
    const prev = sel.value;
    sel.innerHTML = "";
    for (const f of compiled.funcs) {
        const o = document.createElement("option");
        o.value = f.name;
        o.textContent = `${f.name}(${f.params.map((p) => p.name + ": " + p.ty).join(", ")})${f.ret ? " -> " + f.ret : ""}`;
        sel.appendChild(o);
    }
    if ([...sel.options].some((o) => o.value === prev))
        sel.value = prev;
    const hasMandel = compiled.funcs.some((f) => f.name === "render" && f.params.length === 6);
    $("mandel-missing").hidden = hasMandel;
    $("render").disabled = !hasMandel;
    $("compare").disabled = !hasMandel;
    resetDebugger();
    return true;
}
// ---------- mandelbrot ----------
function drawFromMemory(buf) {
    const ctx = $("canvas").getContext("2d");
    const img = new ImageData(new Uint8ClampedArray(buf.slice(0, W * H * 4)), W, H);
    ctx.putImageData(img, 0, 0);
}
function iterations() { return Number($("iters").value); }
// Native execution runs in a Worker so a runaway program cannot freeze the page.
const WORKER_SRC = `onmessage = async (e) => {
  const { bytes, args, runs } = e.data;
  try {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const ex = instance.exports; const times = [];
    for (let k = 0; k < runs; k++) { const t = performance.now(); ex.render(...args); times.push(performance.now() - t); }
    const buf = ex.memory.buffer.slice(0, args[0] * args[1] * 4);
    postMessage({ ok: true, times, buf }, [buf]);
  } catch (err) { postMessage({ ok: false, error: String(err && err.message || err) }); }
};`;
let nativeBusy = false;
function runNative(runs, limitMs) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: "text/javascript" }));
        const w = new Worker(url);
        const done = () => { clearTimeout(timer); w.terminate(); URL.revokeObjectURL(url); nativeBusy = false; };
        const timer = setTimeout(() => { done(); reject(new Error(`stopped after ${limitMs / 1000} s: render did not finish (infinite loop?)`)); }, limitMs);
        w.onmessage = (e) => { done(); e.data.ok ? resolve(e.data) : reject(new Error(e.data.error)); };
        w.onerror = (e) => { done(); reject(new Error(e.message || "worker failed")); };
        nativeBusy = true;
        w.postMessage({ bytes: compiled.bytes, args: [W, H, view.cx, view.cy, view.scale, iterations()], runs });
    });
}
function showNativeError(e) {
    $("mandel-info").textContent = "Native run failed: " + e.message;
}
async function renderWasm() {
    if (!exportsObj || !exportsObj.render || !compiled || nativeBusy)
        return;
    try {
        const r = await runNative(1, 5000);
        drawFromMemory(r.buf);
        $("mandel-info").textContent = `Rendered ${W}×${H} in ${r.times[0].toFixed(1)} ms by compiled WebAssembly, zoom ${(HOME.scale / view.scale).toFixed(1)}×. Click to zoom in, shift-click to zoom out.`;
    }
    catch (e) {
        showNativeError(e);
    }
}
// The same algorithm written directly in JavaScript, for the speed comparison.
function jsRender(out, w, h, cx, cy, scale, max) {
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const px = cx + (x - (w / 2 | 0)) * scale, py = cy + (y - (h / 2 | 0)) * scale;
            let a = 0, b = 0, i = 0;
            while (i < max && a * a + b * b <= 4.0) {
                const t = a * a - b * b + px;
                b = 2.0 * a * b + py;
                a = t;
                i++;
            }
            out[y * w + x] = i === max ? 0xff000000 : (255 << 24 | (255 - (i * 3) % 256) << 16 | (i * 11) % 256 << 8 | (i * 5) % 256) >>> 0;
        }
}
async function raceJs() {
    if (!exportsObj || !exportsObj.render || !compiled || nativeBusy)
        return;
    const best = (f) => { let m = Infinity; for (let k = 0; k < 3; k++) {
        const t = performance.now();
        f();
        m = Math.min(m, performance.now() - t);
    } return m; };
    let r;
    try {
        r = await runNative(3, 10000);
    }
    catch (e) {
        showNativeError(e);
        return;
    }
    const wasmMs = Math.min(...r.times);
    const out = new Uint32Array(W * H);
    const jsMs = best(() => jsRender(out, W, H, view.cx, view.cy, view.scale, iterations()));
    const mem = new Uint32Array(r.buf, 0, W * H);
    let diff = 0;
    for (let i = 0; i < out.length; i++)
        if (out[i] !== mem[i])
            diff++;
    $("mandel-info").textContent = `Best of 3: WebAssembly ${wasmMs.toFixed(1)} ms, plain JavaScript ${jsMs.toFixed(1)} ms. Pixels that differ: ${diff} of ${W * H}. (Modern JS engines are fast too; this is a sanity check, not a benchmark claim.)`;
}
// ---------- debugger ----------
function parseArgs(text, types) {
    const parts = text.split(/[,\s]+/).filter((s) => s.length);
    if (parts.length !== types.length)
        throw new Error(`expected ${types.length} argument(s), got ${parts.length}`);
    return parts.map((p, i) => {
        const v = Number(p);
        if (Number.isNaN(v))
            throw new Error(`argument ${i + 1} ("${p}") is not a number`);
        if (types[i] === "i32" && !Number.isInteger(v))
            throw new Error(`argument ${i + 1} must be an integer`);
        return v;
    });
}
function fmt(v) {
    if (v.t === "i32")
        return String(v.v);
    return Number.isInteger(v.v) ? v.v.toFixed(1) : String(+v.v.toPrecision(10));
}
function setDbgState(text, cls = "") { const s = $("dbg-state"); s.textContent = text; s.className = "status " + cls; }
function resetDebugger() {
    stopPlay();
    machine = null;
    prevLocals = [];
    const fnName = $("dbg-fn").value;
    const ex = EXAMPLES.find((e) => e.source === source.value);
    if (ex && ex.call === fnName)
        $("dbg-args").value = ex.args;
    renderSource(-1);
    for (const id of ["dbg-ins", "dbg-stack", "dbg-locals", "dbg-calls", "dbg-mem"])
        $(id).innerHTML = "";
    $("dbg-fname").textContent = "";
    setDbgState("Choose a function and arguments, then press Start.");
    setButtons();
}
function startDebugger() {
    if (!compiled || !decoded)
        return;
    stopPlay();
    const fi = compiled.funcs.findIndex((f) => f.name === $("dbg-fn").value);
    if (fi < 0)
        return;
    try {
        const args = parseArgs($("dbg-args").value, compiled.funcs[fi].params.map((p) => p.ty));
        machine = new Machine(decoded, fi, args);
        prevLocals = [];
        $("mem-base").value = "0";
        refresh();
    }
    catch (e) {
        setDbgState(e.message, "bad");
    }
}
function setButtons() {
    const live = !!machine && !machine.done && !machine.trap;
    for (const id of ["dbg-step", "dbg-step10", "dbg-play", "dbg-end"])
        $(id).disabled = !live;
    $("dbg-play").textContent = playTimer ? "Pause" : "Play";
}
function stopPlay() { if (playTimer) {
    clearInterval(playTimer);
    playTimer = undefined;
} }
function stepN(n) {
    if (!machine)
        return;
    for (let i = 0; i < n && machine.step(); i++)
        ;
    refresh();
}
function renderSource(activeLine) {
    const el = $("dbg-src");
    const lines = source.value.split("\n");
    el.innerHTML = "";
    lines.forEach((t, i) => {
        const d = document.createElement("div");
        if (i + 1 === activeLine)
            d.className = "cur";
        const n = document.createElement("span");
        n.className = "n";
        n.textContent = String(i + 1);
        d.append(n, document.createTextNode(t || " "));
        el.appendChild(d);
    });
    const cur = el.querySelector(".cur");
    if (cur)
        el.scrollTop = Math.max(0, cur.offsetTop - el.clientHeight / 2);
}
function opClass(op) {
    if (["block", "loop", "if", "else", "end", "br", "br_if", "return"].includes(op))
        return "op-flow";
    if (op.includes("load") || op.includes("store"))
        return "op-mem";
    if (op === "call")
        return "op-call";
    return "";
}
function refresh() {
    const m = machine;
    if (!m || !compiled)
        return;
    const fr = m.frame ?? m.frames[0];
    const cf = compiled.funcs.find((f) => f.name === (fr ? fr.func.name : ""));
    // instructions of the current function
    const insEl = $("dbg-ins");
    if (fr) {
        $("dbg-fname").textContent = "· " + fr.func.name;
        const lv = indentLevels(fr.func.instrs);
        insEl.innerHTML = "";
        fr.func.instrs.forEach((ins, k) => {
            const d = document.createElement("div");
            if (!m.done && !m.trap && k === fr.pc)
                d.className = "cur";
            const off = document.createElement("span");
            off.className = "off";
            off.textContent = (ins.off ?? 0).toString(16).padStart(3, "0");
            const t = document.createElement("span");
            t.className = opClass(ins.op);
            t.textContent = "  ".repeat(lv[k]) + instrText(ins);
            d.append(off, t);
            insEl.appendChild(d);
        });
        const cur = insEl.querySelector(".cur");
        if (cur)
            insEl.scrollTop = Math.max(0, cur.offsetTop - insEl.clientHeight / 2);
        const line = !m.done && !m.trap && cf ? cf.instrs[fr.pc]?.line ?? -1 : -1;
        renderSource(line);
    }
    // value stack (top first)
    const st = $("dbg-stack");
    st.innerHTML = "";
    if (m.stack.length === 0)
        st.innerHTML = '<span class="empty">empty</span>';
    for (let i = m.stack.length - 1; i >= 0; i--) {
        const v = m.stack[i];
        const c = document.createElement("div");
        c.className = "cell " + v.t;
        c.innerHTML = `<span></span><small>${v.t}</small>`;
        c.firstChild.textContent = fmt(v);
        st.appendChild(c);
    }
    // locals
    const loc = $("dbg-locals");
    const names = cf?.localNames ?? [];
    const now = fr ? fr.locals.map(fmt) : [];
    const same = prevLocals.length === now.length;
    loc.innerHTML = "";
    const tbl = document.createElement("table");
    now.forEach((v, i) => {
        const tr = document.createElement("tr");
        const a = document.createElement("td");
        a.textContent = names[i] ?? "local" + i;
        const b = document.createElement("td");
        b.textContent = v;
        if (same && prevLocals[i] !== v)
            b.className = "chg";
        tr.append(a, b);
        tbl.appendChild(tr);
    });
    loc.appendChild(tbl);
    prevLocals = now;
    // call stack (innermost first)
    const calls = $("dbg-calls");
    calls.innerHTML = "";
    for (let i = m.frames.length - 1; i >= 0; i--) {
        const f = m.frames[i];
        const d = document.createElement("div");
        const pn = f.func.params.length;
        d.textContent = `${f.func.name}(${f.locals.slice(0, pn).map(fmt).join(", ")})`;
        calls.appendChild(d);
    }
    // memory
    const baseEl = $("mem-base");
    if (m.lastWrite && $("mem-follow").checked) {
        const wantBase = Math.floor(m.lastWrite.addr / 256) * 256;
        baseEl.value = String(wantBase);
    }
    drawMemory();
    // status
    if (m.trap)
        setDbgState(`Trapped after ${m.steps} steps: ${m.trap}`, "bad");
    else if (m.done)
        setDbgState(`Finished in ${m.steps} steps. Result: ${m.result ? fmt(m.result) : "(none)"}`, "ok");
    else
        setDbgState(`Step ${m.steps}`);
    setButtons();
}
function drawMemory() {
    const m = machine;
    if (!m)
        return;
    const base = Math.max(0, Math.min(Number($("mem-base").value) || 0, m.memory.length - 256)) & ~15;
    const grid = $("dbg-mem");
    const frag = document.createDocumentFragment();
    for (let r = 0; r < 16; r++) {
        const a = document.createElement("div");
        a.className = "a";
        a.textContent = (base + r * 16).toString(16).padStart(6, "0");
        frag.appendChild(a);
        for (let c = 0; c < 16; c++) {
            const addr = base + r * 16 + c;
            const b = document.createElement("div");
            const v = m.memory[addr];
            b.className = "b" + (m.lastWrite && addr >= m.lastWrite.addr && addr < m.lastWrite.addr + m.lastWrite.len ? " w" : v ? " nz" : "");
            b.textContent = v.toString(16).padStart(2, "0");
            frag.appendChild(b);
        }
    }
    grid.replaceChildren(frag);
}
// ---------- wiring ----------
function loadExample(id) {
    const ex = EXAMPLES.find((e) => e.id === id);
    source.value = ex.source;
    view = { ...HOME };
}
function selectTab(name) {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    document.querySelectorAll(".tab").forEach((t) => (t.hidden = t.id !== "tab-" + name));
}
async function init() {
    const sel = $("example");
    for (const e of EXAMPLES) {
        const o = document.createElement("option");
        o.value = e.id;
        o.textContent = e.title;
        sel.appendChild(o);
    }
    loadExample(EXAMPLES[0].id);
    sel.addEventListener("change", async () => {
        loadExample(sel.value);
        await doCompile();
        const ex = EXAMPLES.find((e) => e.id === sel.value);
        $("dbg-fn").value = ex.call;
        $("dbg-args").value = ex.args;
        if (sel.value === "mandelbrot") {
            selectTab("mandel");
            renderWasm();
        }
        else
            selectTab("debug");
        resetDebugger();
    });
    $("compile").addEventListener("click", async () => { if (await doCompile())
        renderWasm(); });
    source.addEventListener("keydown", (ev) => {
        if (ev.key === "Tab") {
            ev.preventDefault();
            document.execCommand("insertText", false, "  ");
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
            ev.preventDefault();
            $("compile").click();
        }
    });
    document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
    $("render").addEventListener("click", renderWasm);
    $("compare").addEventListener("click", raceJs);
    $("iters").addEventListener("input", () => { $("iters-out").textContent = String(iterations()); });
    $("iters").addEventListener("change", renderWasm);
    $("zoom-reset").addEventListener("click", () => { view = { ...HOME }; renderWasm(); });
    $("canvas").addEventListener("click", (ev) => {
        const r = $("canvas").getBoundingClientRect();
        const px = ((ev.clientX - r.left) / r.width) * W, py = ((ev.clientY - r.top) / r.height) * H;
        view.cx += (px - W / 2) * view.scale;
        view.cy += (py - H / 2) * view.scale;
        view.scale *= ev.shiftKey ? 2 : 0.5;
        renderWasm();
    });
    $("dbg-fn").addEventListener("change", () => {
        const f = compiled?.funcs.find((x) => x.name === $("dbg-fn").value);
        const ex = EXAMPLES.find((e) => e.source === source.value && e.call === f?.name);
        $("dbg-args").value = ex ? ex.args : (f?.params.map(() => "1").join(", ") ?? "");
        resetDebugger();
    });
    $("dbg-start").addEventListener("click", startDebugger);
    $("dbg-step").addEventListener("click", () => stepN(1));
    $("dbg-step10").addEventListener("click", () => stepN(10));
    $("dbg-end").addEventListener("click", () => { if (machine) {
        machine.run(5000000);
        refresh();
    } });
    $("dbg-play").addEventListener("click", () => {
        if (playTimer) {
            stopPlay();
            setButtons();
            return;
        }
        playTimer = window.setInterval(() => { stepN(1); if (!machine || machine.done || machine.trap) {
            stopPlay();
            setButtons();
        } }, 120);
        setButtons();
    });
    $("mem-base").addEventListener("input", () => { $("mem-follow").checked = false; drawMemory(); });
    if (await doCompile())
        renderWasm();
    window.__forge = { get machine() { return machine; }, get exports() { return exportsObj; } };
}
init();
