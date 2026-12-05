import { formatHexColor, parseCssColor } from '@usagii/shared';
import type { RawTokenColorRule } from './parser';

/** Resolved TextMate token presentation style for a scope stack. */
export interface ResolvedTokenStyle {
  readonly foreground?: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikethrough: boolean;
}

/** Resolver evaluating TextMate `tokenColors` rules against a token's scope stack. */
export interface ScopeResolver {
  resolve(scopeStack: readonly string[]): ResolvedTokenStyle;
}

interface ParsedFontStyle {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikethrough: boolean;
}

interface ParsedClause {
  readonly positive: readonly string[];
  readonly exclusions: readonly (readonly string[])[];
}

interface CompiledRule {
  readonly ruleIndex: number;
  readonly isGlobal: boolean;
  readonly clauses: readonly ParsedClause[];
  readonly foreground?: string;
  readonly fontStyle?: ParsedFontStyle;
}

const DEFAULT_FONT_STYLE: ParsedFontStyle = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
};

function scopeMatches(scope: string, pattern: string): boolean {
  return scope === pattern || scope.startsWith(`${pattern}.`);
}

function patternDepth(pattern: string): number {
  let depth = 1;
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern.charCodeAt(i) === 46) {
      depth += 1;
    }
  }
  return depth;
}

function parseFontStyle(raw: string): ParsedFontStyle {
  let bold = false;
  let italic = false;
  let underline = false;
  let strikethrough = false;

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return DEFAULT_FONT_STYLE;
  }

  for (const part of trimmed.split(/\s+/)) {
    switch (part.toLowerCase()) {
      case 'bold':
        bold = true;
        break;
      case 'italic':
        italic = true;
        break;
      case 'underline':
        underline = true;
        break;
      case 'strikethrough':
        strikethrough = true;
        break;
      default:
        break;
    }
  }

  return { bold, italic, underline, strikethrough };
}

function splitScopeTerms(segment: string): string[] {
  return segment
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

function parseSelectorClauses(scope: string | readonly string[] | undefined): ParsedClause[] {
  if (scope === undefined) {
    return [];
  }

  const rawEntries = typeof scope === 'string' ? [scope] : scope;
  const clauses: ParsedClause[] = [];

  for (const entry of rawEntries) {
    for (const rawClause of entry.split(',')) {
      const trimmed = rawClause.trim();
      if (trimmed.length === 0) {
        continue;
      }

      const segments = trimmed.split(/\s+-\s+/);
      const positiveSegment = segments[0];
      if (positiveSegment === undefined) {
        continue;
      }
      const positive = splitScopeTerms(positiveSegment);
      if (positive.length === 0) {
        continue;
      }

      const exclusions: string[][] = [];
      for (let i = 1; i < segments.length; i += 1) {
        const exclusionSegment = segments[i];
        if (exclusionSegment === undefined) {
          continue;
        }
        const terms = splitScopeTerms(exclusionSegment);
        if (terms.length > 0) {
          exclusions.push(terms);
        }
      }

      clauses.push({ positive, exclusions });
    }
  }

  return clauses;
}

function matchesExclusion(scopeStack: readonly string[], exclusion: readonly string[]): boolean {
  let exclusionIdx = 0;
  for (let stackIdx = 0; stackIdx < scopeStack.length; stackIdx += 1) {
    const scope = scopeStack[stackIdx];
    const pattern = exclusion[exclusionIdx];
    if (scope !== undefined && pattern !== undefined && scopeMatches(scope, pattern)) {
      exclusionIdx += 1;
      if (exclusionIdx === exclusion.length) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Matches a positive descendant selector against `scopeStack` and returns the specificity vector
 * `[depthAt(N-1), depthAt(N-2), ..., depthAt(0)]`, or `null` when it does not match.
 * Matching ancestors greedily from innermost parent outward maximizes the lexicographic specificity.
 */
function matchPositiveSelector(
  scopeStack: readonly string[],
  positive: readonly string[],
): number[] | null {
  const stackLen = scopeStack.length;
  const patternLen = positive.length;
  if (stackLen === 0 || patternLen === 0) {
    return null;
  }

  const topScope = scopeStack[stackLen - 1];
  const targetPattern = positive[patternLen - 1];
  if (
    topScope === undefined ||
    targetPattern === undefined ||
    !scopeMatches(topScope, targetPattern)
  ) {
    return null;
  }

  const specificity = new Array<number>(stackLen).fill(0);
  specificity[0] = patternDepth(targetPattern);

  let stackIdx = stackLen - 2;
  for (let patIdx = patternLen - 2; patIdx >= 0; patIdx -= 1) {
    const pattern = positive[patIdx];
    if (pattern === undefined) {
      return null;
    }

    let matched = false;
    while (stackIdx >= 0) {
      const scope = scopeStack[stackIdx];
      if (scope !== undefined && scopeMatches(scope, pattern)) {
        specificity[stackLen - 1 - stackIdx] = patternDepth(pattern);
        stackIdx -= 1;
        matched = true;
        break;
      }
      stackIdx -= 1;
    }

    if (!matched) {
      return null;
    }
  }

  return specificity;
}

function compareSpecificity(a: readonly number[], b: readonly number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const aVal = a[i] ?? 0;
    const bVal = b[i] ?? 0;
    if (aVal !== bVal) {
      return aVal - bVal;
    }
  }
  return 0;
}

function matchRule(rule: CompiledRule, scopeStack: readonly string[]): number[] | null {
  if (rule.isGlobal) {
    return new Array<number>(scopeStack.length).fill(0);
  }

  let bestSpecificity: number[] | null = null;
  for (const clause of rule.clauses) {
    let excluded = false;
    for (const exclusion of clause.exclusions) {
      if (matchesExclusion(scopeStack, exclusion)) {
        excluded = true;
        break;
      }
    }
    if (excluded) {
      continue;
    }

    const specificity = matchPositiveSelector(scopeStack, clause.positive);
    if (specificity === null) {
      continue;
    }

    if (bestSpecificity === null || compareSpecificity(specificity, bestSpecificity) > 0) {
      bestSpecificity = specificity;
    }
  }

  return bestSpecificity;
}

function isBetterMatch(
  candidateSpec: readonly number[],
  candidateRuleIndex: number,
  bestSpec: readonly number[] | null,
  bestRuleIndex: number,
): boolean {
  if (bestSpec === null) {
    return true;
  }
  const cmp = compareSpecificity(candidateSpec, bestSpec);
  if (cmp !== 0) {
    return cmp > 0;
  }
  return candidateRuleIndex > bestRuleIndex;
}

function normalizeForeground(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = parseCssColor(raw);
  return parsed === null ? undefined : formatHexColor(parsed);
}

/**
 * Creates a VS Code-compatible TextMate `tokenColors` scope specificity resolver.
 * Resolves `foreground` and `fontStyle` independently by innermost scope depth,
 * then ancestor depth from innermost parent outward, breaking ties by later rule order.
 */
export function createScopeResolver(
  rules: readonly RawTokenColorRule[],
  defaultForeground?: string,
): ScopeResolver {
  const normalizedDefaultFg = normalizeForeground(defaultForeground);
  const compiledRules: CompiledRule[] = rules.map((rule, ruleIndex) => {
    const clauses = parseSelectorClauses(rule.scope);
    const foreground = normalizeForeground(rule.settings.foreground);
    const fontStyle =
      rule.settings.fontStyle !== undefined ? parseFontStyle(rule.settings.fontStyle) : undefined;

    const compiled: {
      ruleIndex: number;
      isGlobal: boolean;
      clauses: readonly ParsedClause[];
      foreground?: string;
      fontStyle?: ParsedFontStyle;
    } = {
      ruleIndex,
      isGlobal: clauses.length === 0,
      clauses,
    };

    if (foreground !== undefined) {
      compiled.foreground = foreground;
    }
    if (fontStyle !== undefined) {
      compiled.fontStyle = fontStyle;
    }
    return compiled;
  });

  return {
    resolve(scopeStack: readonly string[]): ResolvedTokenStyle {
      let bestFgSpec: number[] | null = null;
      let bestFgRuleIndex = -1;
      let bestFg: string | undefined;

      let bestStyleSpec: number[] | null = null;
      let bestStyleRuleIndex = -1;
      let bestStyle: ParsedFontStyle | undefined;

      for (const rule of compiledRules) {
        if (rule.foreground === undefined && rule.fontStyle === undefined) {
          continue;
        }

        const specificity = matchRule(rule, scopeStack);
        if (specificity === null) {
          continue;
        }

        if (
          rule.foreground !== undefined &&
          isBetterMatch(specificity, rule.ruleIndex, bestFgSpec, bestFgRuleIndex)
        ) {
          bestFgSpec = specificity;
          bestFgRuleIndex = rule.ruleIndex;
          bestFg = rule.foreground;
        }

        if (
          rule.fontStyle !== undefined &&
          isBetterMatch(specificity, rule.ruleIndex, bestStyleSpec, bestStyleRuleIndex)
        ) {
          bestStyleSpec = specificity;
          bestStyleRuleIndex = rule.ruleIndex;
          bestStyle = rule.fontStyle;
        }
      }

      const resolvedFg = bestFg ?? normalizedDefaultFg;
      const resolvedStyle = bestStyle ?? DEFAULT_FONT_STYLE;

      if (resolvedFg !== undefined) {
        return {
          foreground: resolvedFg,
          bold: resolvedStyle.bold,
          italic: resolvedStyle.italic,
          underline: resolvedStyle.underline,
          strikethrough: resolvedStyle.strikethrough,
        };
      }

      return {
        bold: resolvedStyle.bold,
        italic: resolvedStyle.italic,
        underline: resolvedStyle.underline,
        strikethrough: resolvedStyle.strikethrough,
      };
    },
  };
}
