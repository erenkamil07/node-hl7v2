/**
 * A number as text without an exponent, which HL7 does not allow: JavaScript
 * writes numbers below 1e-6 and from 1e21 on as `1e-7` and `1e+21`
 */
export function numberToText(value: number): string {
  const text = String(value);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text;
  const [, sign, int, frac = '', exp] = m;
  const digits = int + frac;
  return +exp < 0
    ? sign + '0.' + '0'.repeat(-exp - 1) + digits
    : sign + digits.padEnd(+exp + 1, '0');
}
