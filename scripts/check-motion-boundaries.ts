import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

type Node = {
  type: string;
  loc?: { start: { line: number } };
  [key: string]: unknown;
};

type Path = {
  node: Node;
  scope: {
    getBinding(name: string): { constant: boolean; path: Path } | undefined;
  };
  get(key: string): Path;
};

const requireUi = createRequire(new URL('../packages/ui/package.json', import.meta.url));
const { parseSync, traverse } = requireUi('@babel/core') as {
  parseSync(source: string, options: object): Node;
  traverse(ast: Node, visitor: { enter(path: Path): void }): void;
};

const motionPrimitive = 'packages/ui/src/primitives/motion/';
const uiFeatures = 'packages/ui/src/features/';
const scriptFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const testFile = /(?:^|\/)(?:__tests__|tests?|__fixtures__|fixtures)(?:\/|$)|\.(?:test|spec)\./;
const motionUtility = /^(?:animate-|transition(?:-|$))/;
const styleProperty =
  /^(?:-(?:webkit|moz|ms|o)-)?(?:transition(?:-behavior|-property|-duration|-delay|-timing-function)?|animation(?:-composition|-delay|-direction|-duration|-fill-mode|-iteration-count|-name|-play-state|-timeline|-timing-function|-range(?:-start|-end)?)?)$/i;

function node(value: unknown): Node | undefined {
  if (value && typeof value === 'object' && 'type' in value && typeof value.type === 'string') {
    return value as Node;
  }
}

function nodes(value: unknown): Node[] {
  if (!Array.isArray(value)) return [];
  return value.map(node).filter((item) => item !== undefined);
}

function stringValue(value: Node | undefined): string | undefined {
  if (value?.type === 'StringLiteral') return String(value.value);
  if (value?.type === 'TemplateLiteral' && nodes(value.expressions).length === 0) {
    const quasi = nodes(value.quasis)[0]?.value as { cooked?: string } | undefined;
    return quasi?.cooked;
  }
}

function propertyName(value: unknown): string | undefined {
  const key = node(value);
  if (key?.type === 'Identifier' || key?.type === 'JSXIdentifier') return String(key.name);
  return stringValue(key);
}

function moduleSpecifier(path: Path): string | undefined {
  const n = path.node;
  switch (n.type) {
    case 'ImportDeclaration':
    case 'ExportNamedDeclaration':
    case 'ExportAllDeclaration':
    case 'ImportExpression':
      return stringValue(node(n.source));
    case 'TSExternalModuleReference':
      return stringValue(node(n.expression));
    case 'CallExpression':
    case 'OptionalCallExpression': {
      const callee = node(n.callee);
      const requireCall =
        (callee?.type === 'Identifier' &&
          callee.name === 'require' &&
          !path.scope.getBinding('require')) ||
        ((callee?.type === 'MemberExpression' || callee?.type === 'OptionalMemberExpression') &&
          node(callee.object)?.type === 'Identifier' &&
          propertyName(callee.object) === 'module' &&
          !path.scope.getBinding('module') &&
          (callee.computed ? stringValue(node(callee.property)) : propertyName(callee.property)) ===
            'require');
      if (callee?.type === 'Import' || requireCall) return stringValue(nodes(n.arguments)[0]);
    }
  }
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** The property name when `target` is `<expr>.style.<prop>` or `<expr>.style['<prop>']`, else undefined. */
function styleWriteTarget(target: Node | undefined): string | undefined {
  if (target?.type !== 'MemberExpression' && target?.type !== 'OptionalMemberExpression') return;
  const owner = node(target.object);
  if (propertyName(owner?.property) !== 'style') return;
  return target.computed ? stringValue(node(target.property)) : propertyName(target.property);
}

function utilityName(token: string): string {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '\\') i++;
    else if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) start = i + 1;
  }
  return token.slice(start).replace(/^!|!$/g, '');
}

function collectValues(
  value: Node | undefined,
  kind: 'class' | 'style',
  bindings: WeakMap<Node, Node>,
  visit: (text: string, at: Node, isKey?: boolean) => void,
  seen = new Set<Node>(),
): void {
  if (!value || seen.has(value)) return;
  seen.add(value);
  const collect = (child: unknown) => collectValues(node(child), kind, bindings, visit, seen);
  const literal = stringValue(value);
  if (literal !== undefined) {
    visit(literal, value);
    return;
  }
  switch (value.type) {
    case 'Identifier':
      collect(bindings.get(value));
      break;
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      collect(value.expression);
      break;
    case 'ConditionalExpression':
      collect(value.consequent);
      collect(value.alternate);
      break;
    case 'LogicalExpression':
      if (value.operator !== '&&') collect(value.left);
      collect(value.right);
      break;
    case 'TemplateLiteral':
      for (const quasi of nodes(value.quasis)) {
        const text = quasi.value as { cooked?: string };
        if (text.cooked) visit(text.cooked, quasi);
      }
      for (const expression of nodes(value.expressions)) collect(expression);
      break;
    case 'BinaryExpression':
      if (value.operator === '+') {
        collect(value.left);
        collect(value.right);
      }
      break;
    case 'ArrayExpression':
      for (const element of nodes(value.elements)) collect(element);
      break;
    case 'CallExpression':
      if (kind === 'class' && /^(?:clsx|classNames|cn)$/.test(propertyName(value.callee) ?? '')) {
        for (const argument of nodes(value.arguments)) collect(argument);
      }
      break;
    case 'ObjectExpression':
      for (const property of nodes(value.properties)) {
        if (property.type === 'SpreadElement') {
          collect(property.argument);
        } else {
          const key = node(property.key);
          const name = property.computed ? stringValue(key) : propertyName(key);
          if (name !== undefined && key) visit(name, key, true);
          else if (property.computed) collect(key);
        }
      }
  }
}

function checkSource(
  file: string,
  source: string,
  report: (line: number, message: string) => void,
) {
  const ast = parseSync(source, {
    filename: file,
    configFile: false,
    babelrc: false,
    parserOpts: {
      sourceType: 'unambiguous',
      plugins: [
        ...(/\.[cm]?tsx?$/.test(file) ? ['typescript'] : []),
        ...(/\.[jt]sx$/.test(file) ? ['jsx'] : []),
      ],
    },
  });
  const feature = file.startsWith(uiFeatures);
  const bindings = new WeakMap<Node, Node>();
  const elements: Node[] = [];
  const warn = (at: Node, message: string) => report(at.loc?.start.line ?? 1, message);
  traverse(ast, {
    enter(path) {
      const n = path.node;
      if (!file.startsWith(motionPrimitive)) {
        const specifier = moduleSpecifier(path);
        if (specifier && /^motion(?:[-/]|$)/.test(specifier)) {
          warn(n, `Motion import "${specifier}" is restricted to ${motionPrimitive}`);
        }
      }
      if (!feature) return;
      if (n.type === 'AssignmentExpression') {
        const target = styleWriteTarget(node(n.left));
        if (target && styleProperty.test(kebab(target))) {
          warn(n, `Use shared motion instead of writing style.${target}`);
        }
      }
      if (n.type === 'CallExpression' || n.type === 'OptionalCallExpression') {
        const callee = node(n.callee);
        const object = node(callee?.object);
        const name = callee
          ? callee.computed
            ? stringValue(node(callee.property))
            : propertyName(callee.property)
          : undefined;
        const first = stringValue(nodes(n.arguments)[0]);
        if (
          name === 'setProperty' &&
          propertyName(object?.property) === 'style' &&
          first !== undefined &&
          styleProperty.test(first)
        ) {
          warn(n, `Use shared motion instead of style.setProperty("${first}")`);
        }
      }
      if (n.type === 'Identifier') {
        const binding = path.scope.getBinding(String(n.name));
        const declaration = binding?.path;
        if (binding?.constant && declaration?.node.type === 'VariableDeclarator') {
          const initializer = node(declaration.node.init);
          if (initializer && node(declaration.node.id)?.type === 'Identifier') {
            bindings.set(n, initializer);
          }
        }
      }
      if (n.type === 'JSXAttribute' || n.type === 'JSXElement') elements.push(n);
    },
  });
  const checkCss = (text: string, at: Node) => {
    const css = text.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
    if (/@(?:-webkit-)?keyframes\b/i.test(css)) warn(at, 'Use shared motion instead of keyframes');
    for (const match of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:/g)) {
      const property = match[1] ?? '';
      if (styleProperty.test(property)) warn(at, `Use shared motion instead of "${property}"`);
    }
    for (const match of css.matchAll(/@apply\s+([^;{}]+)/g)) checkClasses(match[1] ?? '', at);
  };
  const checkClasses = (text: string, at: Node) => {
    for (const token of text.split(/\s+/)) {
      if (motionUtility.test(utilityName(token))) {
        warn(at, `Use shared motion instead of Tailwind utility "${token}"`);
      }
    }
  };
  for (const element of elements) {
    if (element.type === 'JSXAttribute') {
      const name = propertyName(element.name);
      const value = node(element.value);
      if (name === 'class' || name === 'className' || name === 'classList') {
        collectValues(value, 'class', bindings, checkClasses);
      } else if (name === 'style') {
        collectValues(value, 'style', bindings, (text, at, isKey) => {
          if (!isKey) checkCss(text, at);
          else if (styleProperty.test(text.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`))) {
            warn(at, `Use shared motion instead of inline style "${text}"`);
          }
        });
      }
    } else if (propertyName(node(element.openingElement)?.name) === 'style') {
      for (const child of nodes(element.children)) {
        if (child.type === 'JSXText') checkCss(String(child.value), child);
        else collectValues(child, 'style', bindings, checkCss);
      }
    }
  }
}

const tracked = Bun.spawnSync(['git', 'ls-files', '--cached', '-z']);
if (tracked.exitCode !== 0) {
  console.error(tracked.stderr.toString());
  process.exit(1);
}

let failures = 0;
for (const file of new Set(tracked.stdout.toString().split('\0'))) {
  if (!scriptFile.test(file) || testFile.test(file)) continue;
  try {
    checkSource(file, readFileSync(file, 'utf8'), (line, message) => {
      console.error(`${file}:${line}: ${message}`);
      failures++;
    });
  } catch (error) {
    console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    failures++;
  }
}
if (failures > 0) process.exitCode = 1;
else console.log('Motion boundary guardrails passed.');
