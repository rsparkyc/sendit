//! JavaScript number formatting, so the mission layer's messages and details
//! read exactly as the TypeScript's: `String(x)` (Number::toString, the
//! shortest round-trip digits in JavaScript's layout) and `x.toFixed(f)`
//! (exact decimal value, ties rounded up in magnitude).

/// `String(x)` for a JavaScript number.
pub fn num(x: f64) -> String {
    let mut s = String::new();
    push_num(&mut s, x);
    s
}

/// The longest `{:e}` of a positive f64 is "d.dddddddddddddddde-ddd".
struct Digits([u8; 32], usize);
impl std::fmt::Write for Digits {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        let to = self.1 + s.len();
        self.0.get_mut(self.1..to).ok_or(std::fmt::Error)?.copy_from_slice(s.as_bytes());
        self.1 = to;
        Ok(())
    }
}

/// `num` at the end of `s`: a long flight's thousands of events are mostly numbers.
pub fn push_num(s: &mut String, x: f64) {
    use std::fmt::Write;
    if x.is_nan() {
        return s.push_str("NaN");
    }
    if x.is_infinite() {
        return s.push_str(if x > 0.0 { "Infinity" } else { "-Infinity" });
    }
    if x == 0.0 {
        return s.push('0');
    }
    if x < 0.0 {
        s.push('-');
    }
    // Rust's `{:e}` gives the shortest round-trip digits: "d.ddde[-]X".
    let mut e = Digits([0; 32], 0);
    write!(e, "{:e}", x.abs()).unwrap();
    let (mant, exp) = std::str::from_utf8(&e.0[..e.1]).unwrap().split_once('e').unwrap();
    let (first, rest) = (&mant[..1], mant.get(2..).unwrap_or(""));
    let k = 1 + rest.len() as i32;
    let n = exp.parse::<i32>().unwrap() + 1; // value = 0.digits * 10^n
    if k <= n && n <= 21 {
        s.push_str(first);
        s.push_str(rest);
        for _ in 0..(n - k) {
            s.push('0');
        }
    } else if 0 < n && n <= 21 {
        let whole = n as usize - 1;
        s.push_str(first);
        s.push_str(&rest[..whole]);
        s.push('.');
        s.push_str(&rest[whole..]);
    } else if -6 < n && n <= 0 {
        s.push_str("0.");
        for _ in 0..(-n) {
            s.push('0');
        }
        s.push_str(first);
        s.push_str(rest);
    } else {
        let e = n - 1;
        s.push_str(first);
        if k > 1 {
            s.push('.');
            s.push_str(rest);
        }
        s.push('e');
        s.push(if e < 0 { '-' } else { '+' });
        write!(s, "{}", e.abs()).unwrap();
    }
}

/// `x.toFixed(f)` for a JavaScript number (0 <= f <= 100).
pub fn fixed(x: f64, f: usize) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.abs() >= 1e21 {
        return num(x);
    }
    let neg = x < 0.0;
    // The exact decimal expansion (a double has at most 1074 fractional digits).
    let exact = format!("{:.1100}", x.abs());
    let (ip, fp) = exact.split_once('.').unwrap();
    let mut digits: Vec<u8> = ip.bytes().chain(fp.bytes().take(f)).map(|b| b - b'0').collect();
    let round_up = fp.as_bytes().get(f).is_some_and(|&d| d >= b'5');
    if round_up {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, 1);
                break;
            }
            i -= 1;
            if digits[i] == 9 {
                digits[i] = 0;
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let int_len = digits.len() - f;
    let mut s = String::new();
    if neg {
        s.push('-');
    }
    for d in &digits[..int_len] {
        s.push((b'0' + d) as char);
    }
    if f > 0 {
        s.push('.');
        for d in &digits[int_len..] {
            s.push((b'0' + d) as char);
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn to_string() {
        for (x, s) in [(1e21, "1e+21"), (1e20, "100000000000000000000"), (1e-7, "1e-7"), (1.5e-6, "0.0000015"), (123.456, "123.456"), (-0.0, "0"), (5e-324, "5e-324"), (5e-324 * 2.0, "1e-323"), (1.2345e25, "1.2345e+25"), (40.0 * 365.25 * 86400.0, "1262304000"), (1e-13, "1e-13"), (0.1, "0.1")] {
            assert_eq!(num(x), s, "{x:e}");
        }
    }
    #[test]
    fn to_fixed() {
        for (x, f, s) in [(0.25, 1, "0.3"), (-0.25, 1, "-0.3"), (1.005, 2, "1.00"), (2.5, 0, "3"), (-0.001, 1, "-0.0"), (-0.0, 1, "0.0"), (123.456, 0, "123"), (9.99, 1, "10.0"), (1e21, 2, "1e+21")] {
            assert_eq!(fixed(x, f), s, "{x} {f}");
        }
    }
}
