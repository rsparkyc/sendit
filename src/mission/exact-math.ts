/**
 * A deterministic 64-bit hash, used by test/ascent.test.ts to pin the core's
 * ascent results (GOLDEN_ASCENT). Only operations ECMAScript defines exactly
 * (Math.imul and 32-bit integer ops): the same digest in every engine.
 *
 * exactLn / exactExp lived here until the last TypeScript caller
 * (sandboxSpheres) moved to the Rust core (#58); the core's own are in
 * core/src/exact_math.rs.
 */

/** Incremental 64-bit hash (two independent 32-bit FNV-1a-style lanes) over float64s, ints and strings. */
export class Hasher {
  private a = 0x811c9dc5 | 0;
  private b = 0x9747b28c | 0;
  private readonly view = new DataView(new ArrayBuffer(8));

  byte(v: number): this {
    this.a = Math.imul(this.a ^ (v & 0xff), 0x01000193);
    this.b = Math.imul(this.b ^ (v & 0xff), 0x5bd1e995);
    this.b ^= this.b >>> 15;
    return this;
  }

  f64(v: number): this {
    this.view.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.byte(this.view.getUint8(i));
    return this;
  }

  u32(v: number): this {
    for (let i = 0; i < 4; i++) this.byte((v >>> (8 * i)) & 0xff);
    return this;
  }

  str(s: string): this {
    this.u32(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.byte(c & 0xff).byte(c >>> 8);
    }
    return this;
  }

  /** 16 lowercase hex digits. */
  hex(): string {
    return (this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0');
  }
}
