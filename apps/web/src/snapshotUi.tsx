/**
 * A setting value, cut to its first 160 characters. Some values are whole
 * documents -- an App Control policy is an XML file -- and printed in full one
 * row fills the panel. The full value is in the export.
 */
export function ClampedValue({ value }: { value: string }) {
  const cut = value.length > 160;
  return (
    <span
      className="break-all font-mono"
      title={cut ? `${value.length} characters; the full value is in the export` : undefined}
    >
      {cut ? `${value.slice(0, 160)}… (${value.length} characters)` : value}
    </span>
  );
}
