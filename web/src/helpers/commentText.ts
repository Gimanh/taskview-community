const TITLE_MAX_LENGTH = 200

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

export function commentPlainText(html: string): string {
  return (parse(html).body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export function commentFirstLine(html: string): string {
  const { body } = parse(html)
  const blocks = [...body.querySelectorAll('p, li, pre')]
  const line = blocks.map((block) => (block.textContent ?? '').replace(/\s+/g, ' ').trim()).find((text) => text.length > 0)
    ?? (body.textContent ?? '').replace(/\s+/g, ' ').trim()
  return line.length > TITLE_MAX_LENGTH ? `${line.slice(0, TITLE_MAX_LENGTH - 1).trimEnd()}…` : line
}
