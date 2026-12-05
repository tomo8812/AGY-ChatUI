// Compare the decimal forms used by the native range's min/step attributes.
// Binary floating-point arithmetic gives inaccurate step residues when a small
// step is added to a much larger minimum.
function decimal(value: number) {
  const [mantissa, rawExponent] = String(value).split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(integer + fraction), exponent: Number(rawExponent ?? 0) - fraction.length };
}

function integerGrid(values: number[]) {
  const decimals = values.map(decimal);
  const exponent = Math.min(...decimals.map(value => value.exponent));
  return {
    exponent,
    integers: decimals.map(value => value.coefficient * 10n ** BigInt(value.exponent - exponent)),
  };
}

export function matchesSliderStep(value: number, min: number, step: number): boolean {
  const { integers: [valueInteger, minimum, increment] } = integerGrid([value, min, step]);
  return (valueInteger - minimum) % increment === 0n;
}

export function sliderThumbValue(value: number, min: number, max: number, step: number): number {
  const bounded = Math.min(max, Math.max(min, value));
  const { exponent, integers: [current, minimum, maximum, increment] } = integerGrid([bounded, min, max, step]);
  const distance = current - minimum;
  const upperIndex = (maximum - minimum) / increment;
  // Native ranges round to the nearest eligible value, upward when tied.
  const roundedIndex = (2n * distance + increment) / (2n * increment);
  const index = roundedIndex > upperIndex ? upperIndex : roundedIndex;
  return Number(`${minimum + index * increment}e${exponent}`);
}
