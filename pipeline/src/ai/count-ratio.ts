const explicitCountRatio = /^for example, (?<part>[0-9]{1,6}) (?<partLabel>[a-z]+ (?<unit>[a-z]+)) out of (?<whole>[0-9]{1,6}) (?<wholeLabel>[a-z]+ \k<unit>) give(?:s)? (?:a|an) (?:[a-z]+ ){1,3}rate of (?<percent>[0-9]{1,3}(?:\.[0-9]{1,2})?) ?(?:percent|%)\.$/iu;

export function quotedCountRatio(sentence?: string, sourceQuote?: string) {
  const example = sentence?.replace(/[“”]/gu, '');
  if (!example || !sourceQuote?.includes(example)) return;
  const match = explicitCountRatio.exec(example)?.groups;
  if (!match || match.partLabel.toLowerCase() === match.wholeLabel.toLowerCase()) return;
  const part = Number(match.part);
  const whole = Number(match.whole);
  const percent = Number(match.percent);
  if (whole === 0 || part > whole || Math.abs(100 * part / whole - percent) > 1e-9) return;
  return { part, whole, percent, partLabel: match.partLabel, wholeLabel: match.wholeLabel };
}
