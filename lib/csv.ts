export function csvCell(value: string | number) {
  const text = String(value);
  const safe = typeof value === "string" && /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function csvAmount(value: string | null) {
  return value && /^-?\d+\.\d{2}$/.test(value) ? value : "";
}
