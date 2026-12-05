/**
 * @primitive GenUiDiagramLayout
 * @invariants
 * - Pure deterministic SVG layout engine for Mermaid `flowchart`, `sequence`, and `er` specs.
 * - Zero `innerHTML`, zero external CDN fetches, zero DOM/network dependencies; cycle-safe topological layering.
 * @consumers `GenUiDiagram.tsx`
 */

export type DiagramShape = 'rect' | 'round' | 'diamond' | 'circle';

export interface FlowchartNode {
  readonly id: string;
  readonly label: string;
  readonly shape: DiagramShape;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FlowchartEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly dashed: boolean;
  readonly d: string;
  readonly labelX: number;
  readonly labelY: number;
}

export interface SequenceParticipant {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly width: number;
}

export interface SequenceMessage {
  readonly fromX: number;
  readonly toX: number;
  readonly y: number;
  readonly label: string;
  readonly dashed: boolean;
  readonly selfLoop: boolean;
}

export interface ErEntity {
  readonly id: string;
  readonly attributes: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ErRelation {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly label: string;
  readonly midX: number;
  readonly midY: number;
}

export type DiagramScene =
  | {
      readonly kind: 'flowchart';
      readonly viewBoxWidth: number;
      readonly viewBoxHeight: number;
      readonly nodes: readonly FlowchartNode[];
      readonly edges: readonly FlowchartEdge[];
    }
  | {
      readonly kind: 'sequence';
      readonly viewBoxWidth: number;
      readonly viewBoxHeight: number;
      readonly participants: readonly SequenceParticipant[];
      readonly messages: readonly SequenceMessage[];
      readonly lifelineTop: number;
      readonly lifelineBottom: number;
    }
  | {
      readonly kind: 'er';
      readonly viewBoxWidth: number;
      readonly viewBoxHeight: number;
      readonly entities: readonly ErEntity[];
      readonly relations: readonly ErRelation[];
    }
  | {
      readonly kind: 'fallback';
      readonly viewBoxWidth: number;
      readonly viewBoxHeight: number;
    };

function cleanLabel(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseNodeToken(token: string): {
  readonly id: string;
  readonly label?: string;
  readonly shape?: DiagramShape;
} {
  const trimmed = token.trim();
  const circleMatch = /^([A-Za-z0-9_.:-]+)\(\((.+)\)\)$/.exec(trimmed);
  if (circleMatch) {
    return {
      id: circleMatch[1] ?? trimmed,
      label: cleanLabel(circleMatch[2] ?? ''),
      shape: 'circle',
    };
  }
  const diamondMatch = /^([A-Za-z0-9_.:-]+)\{(.+)\}$/.exec(trimmed);
  if (diamondMatch) {
    return {
      id: diamondMatch[1] ?? trimmed,
      label: cleanLabel(diamondMatch[2] ?? ''),
      shape: 'diamond',
    };
  }
  const roundMatch = /^([A-Za-z0-9_.:-]+)\((.+)\)$/.exec(trimmed);
  if (roundMatch) {
    return {
      id: roundMatch[1] ?? trimmed,
      label: cleanLabel(roundMatch[2] ?? ''),
      shape: 'round',
    };
  }
  const rectMatch = /^([A-Za-z0-9_.:-]+)\[(.+)\]$/.exec(trimmed);
  if (rectMatch) {
    return {
      id: rectMatch[1] ?? trimmed,
      label: cleanLabel(rectMatch[2] ?? ''),
      shape: 'rect',
    };
  }
  const idOnly = /^([A-Za-z0-9_.:-]+)/.exec(trimmed);
  return { id: idOnly?.[1] ?? trimmed };
}

function measureBoxWidth(label: string, minWidth = 104, maxWidth = 220): number {
  return Math.min(maxWidth, Math.max(minWidth, label.length * 7.6 + 28));
}

function layoutFlowchart(code: string): DiagramScene {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%%'));

  let horizontal = false;
  let reverse = false;
  const nodeMeta = new Map<string, { label: string; shape: DiagramShape }>();
  const rawEdges: Array<{ from: string; to: string; label?: string; dashed: boolean }> = [];

  const ensureNode = (rawToken: string): string => {
    const parsed = parseNodeToken(rawToken);
    if (!parsed.id) return '';
    const prev = nodeMeta.get(parsed.id);
    nodeMeta.set(parsed.id, {
      label: parsed.label ?? prev?.label ?? parsed.id,
      shape: parsed.shape ?? prev?.shape ?? 'rect',
    });
    return parsed.id;
  };

  const edgeRegex = /^(.+?)\s*(-->|-.->|==>|---|-\.-)\s*(?:\|([^|]+)\|)?\s*(.+)$/;
  const labeledLinkRegex = /^(.+?)\s*--\s+([^-][^>]*?)\s+-->\s*(.+)$/;

  for (const line of lines) {
    const dirMatch = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i.exec(line);
    if (dirMatch) {
      const dir = (dirMatch[1] ?? 'TD').toUpperCase();
      horizontal = dir === 'LR' || dir === 'RL';
      reverse = dir === 'BT' || dir === 'RL';
      continue;
    }
    if (/^(?:subgraph|end|classDef|class|style|linkStyle|click)\b/i.test(line)) {
      continue;
    }

    const labeled = labeledLinkRegex.exec(line);
    if (labeled) {
      const from = ensureNode(labeled[1] ?? '');
      const to = ensureNode(labeled[3] ?? '');
      if (from && to) {
        rawEdges.push({ from, to, label: cleanLabel(labeled[2] ?? ''), dashed: false });
      }
      continue;
    }

    const edge = edgeRegex.exec(line);
    if (edge) {
      const from = ensureNode(edge[1] ?? '');
      const op = edge[2] ?? '-->';
      const label = edge[3] ? cleanLabel(edge[3]) : undefined;
      const to = ensureNode(edge[4] ?? '');
      if (from && to) {
        rawEdges.push({ from, to, label, dashed: op.includes('.') });
      }
      continue;
    }

    if (/^[A-Za-z0-9_.:-]+(?:\[\[?|[({])/.test(line)) {
      ensureNode(line);
    }
  }

  if (nodeMeta.size === 0) {
    return { kind: 'fallback', viewBoxWidth: 400, viewBoxHeight: 160 };
  }

  const ids = [...nodeMeta.keys()];
  const inDegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const edge of rawEdges) {
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue = ids.filter((id) => (inDegree.get(id) ?? 0) === 0);
  if (queue.length === 0 && ids[0]) queue.push(ids[0]);
  const visited = new Set<string>();

  for (const id of queue) {
    rank.set(id, 0);
  }

  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr) break;
    visited.add(curr);
    const currRank = rank.get(curr) ?? 0;
    for (const next of adj.get(curr) ?? []) {
      const candidate = currRank + 1;
      if ((rank.get(next) ?? -1) < candidate && candidate <= ids.length) {
        rank.set(next, candidate);
      }
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }

  for (const id of ids) {
    if (!rank.has(id)) rank.set(id, 0);
  }

  const maxRank = Math.max(0, ...rank.values());
  const layers = new Map<number, string[]>();
  for (const id of ids) {
    const r = reverse ? maxRank - (rank.get(id) ?? 0) : (rank.get(id) ?? 0);
    const list = layers.get(r) ?? [];
    list.push(id);
    layers.set(r, list);
  }

  const padding = 28;
  const nodeHeight = 42;
  const colGap = 56;
  const rowGap = 52;
  const positioned = new Map<string, FlowchartNode>();

  const sortedRanks = [...layers.keys()].sort((a, b) => a - b);
  let maxX = 0;
  let maxY = 0;

  if (horizontal) {
    let cursorX = padding;
    for (const r of sortedRanks) {
      const group = layers.get(r) ?? [];
      const layerWidth = Math.max(
        112,
        ...group.map((id) => measureBoxWidth(nodeMeta.get(id)?.label ?? id)),
      );
      group.forEach((id, idx) => {
        const meta = nodeMeta.get(id) ?? { label: id, shape: 'rect' as DiagramShape };
        const width = measureBoxWidth(meta.label);
        const x = cursorX + (layerWidth - width) / 2;
        const y = padding + idx * (nodeHeight + rowGap);
        positioned.set(id, {
          id,
          label: meta.label,
          shape: meta.shape,
          x,
          y,
          width,
          height: nodeHeight,
        });
        maxX = Math.max(maxX, x + width);
        maxY = Math.max(maxY, y + nodeHeight);
      });
      cursorX += layerWidth + colGap;
    }
  } else {
    const maxRowWidth = Math.max(
      240,
      ...sortedRanks.map((r) => {
        const group = layers.get(r) ?? [];
        const widths = group.reduce(
          (sum, id) => sum + measureBoxWidth(nodeMeta.get(id)?.label ?? id),
          0,
        );
        return widths + Math.max(0, group.length - 1) * 28;
      }),
    );

    sortedRanks.forEach((r, layerIdx) => {
      const group = layers.get(r) ?? [];
      const totalGroupWidth =
        group.reduce((sum, id) => sum + measureBoxWidth(nodeMeta.get(id)?.label ?? id), 0) +
        Math.max(0, group.length - 1) * 28;
      let cursorX = padding + Math.max(0, (maxRowWidth - totalGroupWidth) / 2);
      const y = padding + layerIdx * (nodeHeight + rowGap);
      for (const id of group) {
        const meta = nodeMeta.get(id) ?? { label: id, shape: 'rect' as DiagramShape };
        const width = measureBoxWidth(meta.label);
        positioned.set(id, {
          id,
          label: meta.label,
          shape: meta.shape,
          x: cursorX,
          y,
          width,
          height: nodeHeight,
        });
        maxX = Math.max(maxX, cursorX + width);
        maxY = Math.max(maxY, y + nodeHeight);
        cursorX += width + 28;
      }
    });
  }

  const edges: FlowchartEdge[] = [];
  for (const edge of rawEdges) {
    const src = positioned.get(edge.from);
    const dst = positioned.get(edge.to);
    if (!src || !dst) continue;
    const x1 = horizontal ? src.x + src.width : src.x + src.width / 2;
    const y1 = horizontal ? src.y + src.height / 2 : src.y + src.height;
    const x2 = horizontal ? dst.x : dst.x + dst.width / 2;
    const y2 = horizontal ? dst.y + dst.height / 2 : dst.y;
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const d = horizontal
      ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
    edges.push({
      from: edge.from,
      to: edge.to,
      label: edge.label,
      dashed: edge.dashed,
      d,
      labelX: midX,
      labelY: midY,
    });
  }

  return {
    kind: 'flowchart',
    viewBoxWidth: Math.max(280, Math.ceil(maxX + padding)),
    viewBoxHeight: Math.max(140, Math.ceil(maxY + padding)),
    nodes: [...positioned.values()],
    edges,
  };
}

function layoutSequence(code: string): DiagramScene {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%%'));

  const participantOrder: string[] = [];
  const participantLabels = new Map<string, string>();
  const rawMessages: Array<{ from: string; to: string; label: string; dashed: boolean }> = [];

  const ensureParticipant = (id: string, label?: string): void => {
    if (!participantLabels.has(id)) {
      participantOrder.push(id);
      participantLabels.set(id, label ?? id);
    } else if (label) {
      participantLabels.set(id, label);
    }
  };

  for (const line of lines) {
    if (/^sequenceDiagram\b/i.test(line)) continue;
    const partMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (partMatch) {
      const id = partMatch[1] ?? '';
      if (id) ensureParticipant(id, partMatch[2] ? cleanLabel(partMatch[2]) : id);
      continue;
    }
    const msgMatch = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(
      line,
    );
    if (msgMatch) {
      const from = msgMatch[1] ?? '';
      const arrow = msgMatch[2] ?? '->>';
      const to = msgMatch[3] ?? '';
      const label = msgMatch[4]?.trim() ?? '';
      if (from && to) {
        ensureParticipant(from);
        ensureParticipant(to);
        rawMessages.push({ from, to, label, dashed: arrow.startsWith('--') });
      }
    }
  }

  if (participantOrder.length === 0) {
    return { kind: 'fallback', viewBoxWidth: 400, viewBoxHeight: 160 };
  }

  const padding = 24;
  const colSpacing = 160;
  const headerHeight = 36;
  const rowStep = 46;
  const participants: SequenceParticipant[] = participantOrder.map((id, idx) => {
    const label = participantLabels.get(id) ?? id;
    const width = measureBoxWidth(label, 96, 148);
    return { id, label, x: padding + idx * colSpacing + colSpacing / 2, width };
  });

  const centerById = new Map(participants.map((p) => [p.id, p.x]));
  const lifelineTop = padding + headerHeight;
  const messages: SequenceMessage[] = rawMessages.map((m, idx) => {
    const fromX = centerById.get(m.from) ?? padding;
    const toX = centerById.get(m.to) ?? padding;
    return {
      fromX,
      toX,
      y: lifelineTop + 34 + idx * rowStep,
      label: m.label,
      dashed: m.dashed,
      selfLoop: m.from === m.to,
    };
  });

  const lifelineBottom = lifelineTop + 34 + Math.max(1, messages.length) * rowStep;
  return {
    kind: 'sequence',
    viewBoxWidth: Math.max(320, padding * 2 + participantOrder.length * colSpacing),
    viewBoxHeight: lifelineBottom + padding,
    participants,
    messages,
    lifelineTop,
    lifelineBottom,
  };
}

function layoutEr(code: string): DiagramScene {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%%'));

  const entityOrder: string[] = [];
  const attrsByEntity = new Map<string, string[]>();
  const relationsRaw: Array<{ left: string; right: string; label: string }> = [];
  let activeEntity: string | null = null;

  const ensureEntity = (name: string): void => {
    if (!attrsByEntity.has(name)) {
      entityOrder.push(name);
      attrsByEntity.set(name, []);
    }
  };

  for (const line of lines) {
    if (/^erDiagram\b/i.test(line)) continue;
    if (activeEntity) {
      if (line === '}') {
        activeEntity = null;
      } else {
        attrsByEntity.get(activeEntity)?.push(line.replace(/\s+/g, ' '));
      }
      continue;
    }
    const blockStart = /^([A-Za-z0-9_-]+)\s*\{$/.exec(line);
    if (blockStart) {
      const name = blockStart[1] ?? '';
      if (name) {
        ensureEntity(name);
        activeEntity = name;
      }
      continue;
    }
    const relMatch = /^([A-Za-z0-9_-]+)\s+[|o}{]+--[|o}{]+\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(
      line,
    );
    if (relMatch) {
      const left = relMatch[1] ?? '';
      const right = relMatch[2] ?? '';
      const label = cleanLabel(relMatch[3] ?? '');
      if (left && right) {
        ensureEntity(left);
        ensureEntity(right);
        relationsRaw.push({ left, right, label });
      }
    }
  }

  if (entityOrder.length === 0) {
    return { kind: 'fallback', viewBoxWidth: 400, viewBoxHeight: 160 };
  }

  const padding = 24;
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(entityOrder.length))));
  const colGap = 72;
  const rowGap = 56;
  const boxWidth = 168;

  const entitiesMap = new Map<string, ErEntity>();
  let maxX = 0;
  let maxY = 0;

  entityOrder.forEach((id, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const attrs = (attrsByEntity.get(id) ?? []).slice(0, 5);
    const height = 34 + (attrs.length > 0 ? attrs.length * 18 + 10 : 0);
    const x = padding + col * (boxWidth + colGap);
    const y = padding + row * (110 + rowGap);
    entitiesMap.set(id, { id, attributes: attrs, x, y, width: boxWidth, height });
    maxX = Math.max(maxX, x + boxWidth);
    maxY = Math.max(maxY, y + height);
  });

  const relations: ErRelation[] = [];
  for (const rel of relationsRaw) {
    const a = entitiesMap.get(rel.left);
    const b = entitiesMap.get(rel.right);
    if (!a || !b) continue;
    const x1 = a.x + a.width / 2;
    const y1 = a.y + a.height / 2;
    const x2 = b.x + b.width / 2;
    const y2 = b.y + b.height / 2;
    relations.push({
      x1,
      y1,
      x2,
      y2,
      label: rel.label,
      midX: (x1 + x2) / 2,
      midY: (y1 + y2) / 2,
    });
  }

  return {
    kind: 'er',
    viewBoxWidth: Math.max(300, maxX + padding),
    viewBoxHeight: Math.max(140, maxY + padding),
    entities: [...entitiesMap.values()],
    relations,
  };
}

/** Parses and computes deterministic SVG scene geometry for a `Diagram` macro. */
export function layoutDiagramScene(
  kind: 'flowchart' | 'sequence' | 'er',
  code: string,
): DiagramScene {
  if (kind === 'flowchart') return layoutFlowchart(code);
  if (kind === 'sequence') return layoutSequence(code);
  return layoutEr(code);
}
