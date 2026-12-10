// Markdown enough for a reply: fences, tables, headings, paragraphs. Everything
// is escaped before it is marked up.

const HTML_ESCAPES: Record<string, string> = {
  '"': '&quot;',
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (character) => HTML_ESCAPES[character]);
const inline = (text: string) =>
  escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isTableSeparator = (line: string) => /^\s*\|[\s:|-]+\|\s*$/.test(line);
const isFence = (line: string) => /^\s*```/.test(line);
const isHeading = (line: string) => /^#{1,6}\s/.test(line);
const cellsOf = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

export function markdown(text: string): string {
  const lines = text.split('\n');
  const html: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (isFence(line)) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !isFence(lines[index]))
        code.push(lines[index++]);
      index++;
      html.push(`<pre>${escapeHtml(code.join('\n'))}</pre>`);
      continue;
    }
    if (isTableRow(line)) {
      const rows: string[] = [];
      while (index < lines.length && isTableRow(lines[index]))
        rows.push(lines[index++]);
      const body = rows
        .filter((row) => !isTableSeparator(row))
        .map((row, rowIndex) => {
          const tag = rowIndex ? 'td' : 'th';
          return `<tr>${cellsOf(row)
            .map((cell) => `<${tag}>${inline(cell)}</${tag}>`)
            .join('')}</tr>`;
        })
        .join('');
      html.push(`<table>${body}</table>`);
      continue;
    }
    const heading = /^#{1,6}\s+(.*)/.exec(line);
    if (heading) {
      html.push(`<h4>${inline(heading[1])}</h4>`);
      index++;
      continue;
    }
    if (!line.trim()) {
      index++;
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !isFence(lines[index]) &&
      !isTableRow(lines[index]) &&
      !isHeading(lines[index])
    ) {
      paragraph.push(lines[index++]);
    }
    html.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
  }
  return html.join('');
}
