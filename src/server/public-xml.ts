import { SaxesParser } from 'saxes';

type Element = { name: string; text: string; children: Element[] };

export function parsePublicXml(document: string, rootName: string): Element {
  const parser = new SaxesParser();
  const stack: Element[] = [];
  let root: Element | undefined;
  let elements = 0;
  parser.on('doctype', () => { throw new Error('Unexpected XML declaration'); });
  parser.on('opentag', ({ name }) => {
    if (++elements > 10_000 || stack.length >= 12) throw new Error('XML limit exceeded');
    const element = { name, text: '', children: [] };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else root = element;
    stack.push(element);
  });
  function append(text: string) {
    const element = stack.at(-1);
    if (element) element.text += text;
  }
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => { stack.pop(); });
  parser.write(document).close();
  if (!root || root.name !== rootName || !/^0+$/.test(field(root, 'resultCode'))) throw new Error('Public data error');
  return root;
}

export function field(element: Element, name: string): string {
  return element.children.find((child) => child.name === name)?.text.trim() ?? '';
}
