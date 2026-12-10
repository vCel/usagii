import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import { PillButton } from '../../primitives/controls/PillButton';
import { SplitMenuButton } from '../../primitives/controls/SplitMenuButton';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Eraser,
  Keyboard,
  Plus,
  SquareTerminal,
  Trash2,
} from '../../primitives/icon';
import type { TerminalProfileRegistry } from '../../registries/terminalProfileRegistry';
import type { TerminalSessions } from './terminalSessions';

// Terminal chrome lives apart from `TerminalView` so the shell can render the header actions and the
// floating key row eagerly while the xterm-backed view itself stays in a lazily loaded chunk.

/** Translator for `terminal.*` keys (the app passes `i18n.t`). */
export type TerminalTranslate = (key: `terminal.${string}`) => string;

export interface TerminalViewProps {
  readonly sessions: TerminalSessions;
  readonly profiles: TerminalProfileRegistry;
  readonly t: TerminalTranslate;
  /** When true, locks the view to one default-profile session with no vertical tab list. */
  readonly singleSession?: boolean;
  /** When true, omits the inline key row (the host renders {@link TerminalKeyRow} in a floating slot). */
  readonly hideKeyRow?: boolean;
  /** When true, suspends fit() / resize work while kept alive in a hidden tab. */
  readonly hidden?: () => boolean;
}

export const terminalIcon = (): JSX.Element => (
  <SquareTerminal class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
);

/** Header actions for the terminal pane, rendered by `<BottomDrawerHost />` in the shared tab bar. */
export function TerminalHeaderActions(props: TerminalViewProps): JSX.Element {
  const s = props.sessions;
  const menuItems = createMemo(() => {
    const probed = s.profiles().available;
    if (probed.length > 0) {
      return probed.map((id) => ({
        id,
        label: props.profiles.label(id),
        icon: props.profiles.get(id)?.icon ?? terminalIcon,
        isDefault: id === s.profiles().defaultProfile,
      }));
    }
    // The engine probe (offline / IPC missing) returned nothing: fall back to the static profile
    // registry so the profile chevron next to "+" never disappears.
    return props.profiles.list().map((entry) => ({
      id: entry.id,
      label: entry.label,
      icon: entry.icon ?? terminalIcon,
      isDefault: entry.id === s.profiles().defaultProfile,
    }));
  });
  return (
    <div data-terminal-actions="true" class="flex items-center gap-1">
      <SplitMenuButton
        label={props.t('terminal.new')}
        icon={() => <Plus class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />}
        onClick={() => void s.create(null)}
        menuLabel={props.t('terminal.pickProfile')}
        items={menuItems()}
        defaultTag={props.t('terminal.defaultTag')}
        onSelect={(id) => void s.create(id)}
      />
      <PillButton
        variant="ghost"
        size="sm"
        iconOnly
        ariaLabel={props.t('terminal.keyRow')}
        title={props.t('terminal.keyRow')}
        ariaPressed={s.keyRowVisible()}
        onClick={() => s.setKeyRowVisible(!s.keyRowVisible())}
      >
        <Keyboard class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
      </PillButton>
      <PillButton
        variant="ghost"
        size="sm"
        iconOnly
        ariaLabel={props.t('terminal.clear')}
        title={props.t('terminal.clear')}
        disabled={!s.active()}
        onClick={() => s.clear()}
      >
        <Eraser class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
      </PillButton>
      <PillButton
        variant="destructive"
        size="sm"
        iconOnly
        ariaLabel={props.t('terminal.kill')}
        title={props.t('terminal.kill')}
        disabled={!s.active()}
        onClick={() => {
          const id = s.activeId();
          if (id) void s.close(id);
        }}
      >
        <Trash2 class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
      </PillButton>
    </div>
  );
}

/** Floating / inline shortcut key row for touch & quick terminal control keys. */
export function TerminalKeyRow(props: TerminalViewProps): JSX.Element {
  const s = props.sessions;
  // Keys never take focus from the shell: mousedown is cancelled, the click sends the key.
  const keep = (event: MouseEvent): void => event.preventDefault();
  const key = (label: string, send: () => void, content?: () => JSX.Element) => (
    <PillButton
      variant="ghost"
      size="xs"
      ariaLabel={content ? label : undefined}
      title={content ? label : undefined}
      onMouseDown={keep}
      onClick={send}
    >
      {content ? content() : label}
    </PillButton>
  );
  const modifier = (mod: 'ctrl' | 'alt', label: string) => (
    <PillButton
      variant="ghost"
      size="xs"
      ariaPressed={s.modifiers()[mod]}
      onMouseDown={keep}
      onClick={() => s.toggleModifier(mod)}
    >
      {label}
    </PillButton>
  );
  const arrow = (Icon: typeof ArrowUp) => () => (
    <Icon class="w-4 h-4 stroke-icon" aria-hidden="true" />
  );
  // Grouped by role (escape keys, modifiers, navigation, interrupt) on one quiet rail.
  return (
    <Show when={s.keyRowVisible()}>
      <div
        role="toolbar"
        aria-label={props.t('terminal.keys')}
        data-terminal-key-row="true"
        class="flex flex-wrap items-center gap-x-2 gap-y-1 shrink-0"
      >
        <div class="ura-key-group">
          {key('Esc', () => s.sendKey('esc'))}
          {key('Tab', () => s.sendKey('tab'))}
        </div>
        <div class="ura-key-group">
          {modifier('ctrl', 'Ctrl')}
          {modifier('alt', 'Alt')}
        </div>
        <div class="ura-key-group">
          {key('Left', () => s.sendKey('left'), arrow(ArrowLeft))}
          {key('Up', () => s.sendKey('up'), arrow(ArrowUp))}
          {key('Down', () => s.sendKey('down'), arrow(ArrowDown))}
          {key('Right', () => s.sendKey('right'), arrow(ArrowRight))}
        </div>
        <div class="ura-key-group">{key('Ctrl+C', () => s.sendInput('\x03'))}</div>
      </div>
    </Show>
  );
}
