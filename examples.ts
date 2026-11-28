export interface Example { id: string; title: string; source: string; call: string; args: string }

export const MANDELBROT = `// Mandelbrot set, written in Forge and compiled to WebAssembly.
// Pixels are written straight into linear memory (RGBA, one i32 per pixel).

// How many iterations until the point (cx, cy) escapes? Returns max if it never does.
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

// Turn an iteration count into an RGBA pixel (0xAABBGGRR as a little-endian i32).
fn color(i: i32, max: i32) -> i32 {
  if i == max { return -16777216; }
  let r = (i * 5) % 256;
  let g = (i * 11) % 256;
  let b = 255 - (i * 3) % 256;
  return (255 << 24) | (b << 16) | (g << 8) | r;
}

// Fill memory with a w x h picture centred on (cx, cy); 'scale' is the size of one pixel.
fn render(w: i32, h: i32, cx: f64, cy: f64, scale: f64, max: i32) {
  let y = 0;
  while y < h {
    let x = 0;
    while x < w {
      let px = cx + (x - w / 2) as f64 * scale;
      let py = cy + (y - h / 2) as f64 * scale;
      store_i32((y * w + x) * 4, color(mandel(px, py, max), max));
      x = x + 1;
    }
    y = y + 1;
  }
}
`;

export const EXAMPLES: Example[] = [
  { id: "mandelbrot", title: "Mandelbrot (live demo)", source: MANDELBROT, call: "mandel", args: "-0.5, 0.5, 20" },
  {
    id: "fib", title: "Recursive Fibonacci",
    source: `// Recursion: watch the call stack grow and shrink.
fn fib(n: i32) -> i32 {
  if n < 2 { return n; }
  return fib(n - 1) + fib(n - 2);
}
`, call: "fib", args: "5",
  },
  {
    id: "gcd", title: "Euclid's GCD",
    source: `// Greatest common divisor with a while loop.
fn gcd(a: i32, b: i32) -> i32 {
  while b != 0 {
    let t = a % b;
    a = b;
    b = t;
  }
  return a;
}
`, call: "gcd", args: "84, 36",
  },
  {
    id: "sieve", title: "Sieve of Eratosthenes (memory)",
    source: `// Count primes up to n. Flags live in linear memory, 4 bytes each:
// watch the memory grid light up as multiples are crossed out.
fn sieve(n: i32) -> i32 {
  let i = 2;
  while i <= n {
    store_i32(i * 4, 1);
    i = i + 1;
  }
  let p = 2;
  let count = 0;
  while p <= n {
    if load_i32(p * 4) == 1 {
      count = count + 1;
      if p <= n / p {
        let m = p * p;
        while m <= n {
          store_i32(m * 4, 0);
          m = m + p;
        }
      }
    }
    p = p + 1;
  }
  return count;
}
`, call: "sieve", args: "30",
  },
  {
    id: "floats", title: "Floats and conversions",
    source: `// Newton's method for square roots, plus i32 <-> f64 casts.
fn newton(x: f64) -> f64 {
  let g = x / 2.0;
  let i = 0;
  while i < 6 {
    g = (g + x / g) / 2.0;
    i = i + 1;
  }
  return g;
}

fn isqrt(n: i32) -> i32 {
  return newton(n as f64) as i32;
}
`, call: "isqrt", args: "200",
  },
];
