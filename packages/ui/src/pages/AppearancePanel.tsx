import type { JSX } from '@solidjs/web';
import {
  type AppearanceSettings,
  BUILTIN_THEMES,
  type BuiltinThemeId,
  builtinThemeForSlot,
  DEFAULT_APPEARANCE_SETTINGS,
  type ThemeSlotKind,
  type ThemeSnapshot,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';
import {
  Badge,
  Button,
  SegmentedControl,
  Select,
  Switch,
  Tooltip,
  usePrimitiveTranslate,
} from '../components/primitives';
import { appearanceErrorKey } from '../i18n/appearance-error';
import type { CatalogKey } from '../i18n/types';
import type { AppearanceSession, SlotTarget, ThemeScanEntry } from '../lib/appearance-session';
import type { FilePickerFn } from '../lib/file-picker';
import {
  ChoiceCardGrid,
  type ChoiceCardItem,
  InlineAlert,
  NumberStepper,
} from '../primitives/controls';
import { type SwatchPalette, ThemeSwatchPreview } from '../primitives/display';
import { PropertyGroup, PropertyRow } from '../primitives/form';
import { Moon, RotateCcw, Sun } from '../primitives/icon';
import { useIndexSubpage } from '../primitives/tabs';
import type { ResolvedAppearance } from '../theme/media-queries';
import { themePalette } from './appearance-palette';

/** Props for {@link AppearancePanel}; all ports are injected so tests and the shell share one session. */
export interface AppearancePanelProps {
  readonly session: AppearanceSession;
  readonly resolved: ResolvedAppearance;
  readonly pickFile: FilePickerFn;
}

type Field =
  | SlotTarget
  | 'mode'
  | 'interfaceFont'
  | 'codeFont'
  | 'interfaceFontSize'
  | 'chatFontSize'
  | 'interfaceFontWeight'
  | 'terminalFontSize'
  | 'spacingDensity'
  | 'locale'
  | 'timeFormat'
  | 'chatWidth'
  | 'followStreaming'
  | 'collapseLongUserMessages'
  | 'stickyUserHeader'
  | 'promptNavigator'
  | 'inlineAssistantActions'
  | 'visualResponses'
  | 'activeTurnSendMode'
  | 'reduceMotion'
  | 'highContrast'
  | 'reduceTransparency'
  | 'import'
  | 'scan';

const BUILTIN_KEYS: Record<BuiltinThemeId, CatalogKey> = {
  'usagii-warm-light': 'appearance.builtin.warmLight',
  'usagii-dark': 'appearance.builtin.dark',
  'high-contrast': 'appearance.builtin.highContrast',
};

const BUILTIN_DESCRIPTION_KEYS: Record<BuiltinThemeId, CatalogKey> = {
  'usagii-warm-light': 'appearance.builtin.warmLight.description',
  'usagii-dark': 'appearance.builtin.dark.description',
  'high-contrast': 'appearance.builtin.highContrast.description',
};

const SOURCE_KEYS: Record<ThemeSnapshot['sourceApp'], CatalogKey> = {
  vscode: 'appearance.sourceApp.vscode',
  'vscode-insiders': 'appearance.sourceApp.vscodeInsiders',
  cursor: 'appearance.sourceApp.cursor',
  'vscode-oss': 'appearance.sourceApp.vscodeOss',
  file: 'appearance.sourceApp.file',
};

const DISCOVERY_KINDS: Record<ThemeScanEntry['uiTheme'], ThemeSlotKind> = {
  vs: 'light',
  'vs-dark': 'dark',
  'hc-light': 'hc-light',
  'hc-black': 'hc-dark',
};

// Keeps discovery option values disjoint from durable slot theme IDs.
const DISCOVERY_PREFIX = 'discovery:';

/** The Appearance settings panel composed from the approved primitives. */
export function AppearancePanel(props: AppearancePanelProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [field, setField] = createSignal<Field | null>(null);
  const [picking, setPicking] = createSignal(false);
  const [pickerFailed, setPickerFailed] = createSignal(false);
  // The card whose save is in flight, so its spinner shows instead of the still-checked one.
  const [pendingId, setPendingId] = createSignal<string | null>(null);
  // 'themes' is the Color Themes sub-page; the settings host draws its "Appearance / Color Themes" header.
  const [view, setView] = createSignal<'main' | 'themes'>('main');
  const announceSubpage = useIndexSubpage();
  createEffect(
    () =>
      view() === 'themes'
        ? {
            title: t('appearance.themes.title'),
            description: t('appearance.themes.description'),
          }
        : null,
    (subpage) => {
      announceSubpage(subpage ? { ...subpage, onBack: () => setView('main') } : null);
    },
  );
  onCleanup(() => announceSubpage(null));

  const settings = (): AppearanceSettings => props.session.state().settings;
  const ready = (): boolean => props.session.ready();
  const busyFor = (target: Field): boolean => props.session.busy() !== null && field() === target;

  const slotKind = (target: SlotTarget): ThemeSlotKind => {
    if (props.resolved.mode !== 'hc') {
      return target;
    }
    return target === 'light' ? 'hc-light' : 'hc-dark';
  };

  // Compact strip with the theme's origin as its corner tag (Built-in / VS Code / file), as in the theme grid.
  const swatch = (palette: SwatchPalette | null, tag: string) => () => (
    <ThemeSwatchPreview palette={palette} size="compact" tag={tag} />
  );

  const slotOptions = (target: SlotTarget): ChoiceCardItem[] => {
    const kind = slotKind(target);
    const builtin = builtinThemeForSlot(kind);
    return [
      {
        id: builtin,
        label: t(BUILTIN_KEYS[builtin]),
        description: t(BUILTIN_DESCRIPTION_KEYS[builtin]),
        media: swatch(themePalette(BUILTIN_THEMES[builtin]), t('appearance.builtin.label')),
      },
      ...props.session
        .state()
        .themes.filter((theme) => theme.slotKind === kind)
        .map((theme) => ({
          id: theme.themeId,
          label: theme.label,
          media: swatch(themePalette(theme.tokens), t(SOURCE_KEYS[theme.sourceApp])),
        })),
      ...props.session
        .discoveries()
        .filter((entry) => DISCOVERY_KINDS[entry.uiTheme] === kind)
        .map((entry) => ({
          id: `${DISCOVERY_PREFIX}${entry.id}`,
          label: entry.label,
          badges: [{ label: t('appearance.previewAfterImport'), tone: 'info' as const }],
          media: swatch(null, t(SOURCE_KEYS[entry.sourceApp])),
        })),
    ];
  };

  const lightOptions = createMemo(() => slotOptions('light'));
  const darkOptions = createMemo(() => slotOptions('dark'));

  // Which slot's themes the grid lists; opens on the slot that is on screen now.
  const [listTab, setListTab] = createSignal<SlotTarget>(props.resolved.underlyingPolarity);
  const listTabItems = (): ChoiceCardItem[] =>
    listTab() === 'light' ? lightOptions() : darkOptions();
  const listTabOptions = createMemo(() => [
    {
      value: 'light' as const,
      label: (
        <span class="ura-appearance-tab">
          <Sun class="stroke-icon w-4 h-4" aria-hidden="true" />
          {t('appearance.mode.light')}
        </span>
      ),
    },
    {
      value: 'dark' as const,
      label: (
        <span class="ura-appearance-tab">
          <Moon class="stroke-icon w-4 h-4" aria-hidden="true" />
          {t('appearance.mode.dark')}
        </span>
      ),
    },
  ]);

  // Shows the effective fallback without overwriting the persisted ID.
  const slotValue = (target: SlotTarget, options: readonly ChoiceCardItem[]): string => {
    const persisted = target === 'light' ? settings().lightSlot : settings().darkSlot;
    return options.some((option) => option.id === persisted)
      ? persisted
      : (options[0]?.id ?? persisted);
  };

  const save = (target: Field, patch: Partial<AppearanceSettings>): void => {
    setField(target);
    void props.session.setSettings(patch);
  };

  const chooseSlot = (target: SlotTarget, value: string): void => {
    setPendingId(value);
    if (value.startsWith(DISCOVERY_PREFIX)) {
      const entry = props.session
        .discoveries()
        .find((candidate) => `${DISCOVERY_PREFIX}${candidate.id}` === value);
      if (entry !== undefined) {
        setField(target);
        void props.session.selectDiscovery(entry, target);
      }
      return;
    }
    const slot = value as AppearanceSettings['lightSlot'];
    save(target, target === 'light' ? { lightSlot: slot } : { darkSlot: slot });
  };

  const importFile = async (): Promise<void> => {
    if (picking()) {
      return;
    }
    setField('import');
    setPickerFailed(false);
    setPicking(true);
    let path: string | null;
    try {
      path = await props.pickFile(t('appearance.importFile'), t('appearance.pickerFilter'));
    } catch {
      setPickerFailed(true);
      return;
    } finally {
      setPicking(false);
    }
    if (path !== null) {
      await props.session.importFile(path);
    }
  };

  const rescan = (): void => {
    setField('scan');
    void props.session.rescan();
  };

  const currentThemeName = (): string => {
    const active = props.resolved.activeTheme;
    if (active !== null) {
      return active.label;
    }
    const kind = props.resolved.mode === 'hc' ? 'hc-light' : props.resolved.underlyingPolarity;
    return t(BUILTIN_KEYS[builtinThemeForSlot(kind)]);
  };

  const activePalette = (): SwatchPalette => {
    const active = props.resolved.activeTheme;
    if (active !== null) {
      return themePalette(active.tokens);
    }
    const kind = props.resolved.mode === 'hc' ? 'hc-light' : props.resolved.underlyingPolarity;
    return themePalette(BUILTIN_THEMES[builtinThemeForSlot(kind)]);
  };

  // The slot whose theme is on screen now; its checked card carries the "Active" badge.
  const activeSlot = (): SlotTarget => props.resolved.underlyingPolarity;

  const currentThemeDescription = (): string => {
    const active = props.resolved.activeTheme;
    if (active !== null) {
      return t(SOURCE_KEYS[active.sourceApp]);
    }
    const kind = props.resolved.mode === 'hc' ? 'hc-light' : props.resolved.underlyingPolarity;
    return `${t(BUILTIN_DESCRIPTION_KEYS[builtinThemeForSlot(kind)])} · ${t('appearance.builtin.label')}`;
  };

  const activeModeName = (): string => {
    if (props.resolved.mode === 'hc') {
      return t('appearance.highContrast.label');
    }
    return t(
      props.resolved.underlyingPolarity === 'dark'
        ? 'appearance.mode.dark'
        : 'appearance.mode.light',
    );
  };

  // "Dark · Dark" says nothing twice; the theme name alone covers it when it matches the mode.
  const heroCaption = (): string =>
    currentThemeName() === activeModeName()
      ? currentThemeName()
      : t('appearance.preview.caption', { theme: currentThemeName(), mode: activeModeName() });

  const errorFor = (target: Field): string | undefined => {
    const code = props.session.errorCode();
    const operation = props.session.errorOperation();
    if (code === null || operation === 'load' || field() !== target) {
      return undefined;
    }
    const cause = t(appearanceErrorKey(code));
    return operation === 'import'
      ? `${cause} ${t('appearance.unchangedTheme', { theme: currentThemeName() })}`
      : cause;
  };

  const loadError = (): string | undefined => {
    const code = props.session.errorCode();
    return props.session.errorOperation() === 'load' && code !== null
      ? t(appearanceErrorKey(code))
      : undefined;
  };

  const modeOptions = createMemo(() => [
    { value: 'light' as const, label: t('appearance.mode.light') },
    { value: 'dark' as const, label: t('appearance.mode.dark') },
    { value: 'system' as const, label: t('appearance.mode.system') },
  ]);
  const interfaceFontOptions = createMemo(() => [
    { value: 'inter' as const, label: t('appearance.interfaceFont.inter') },
    { value: 'system' as const, label: t('appearance.interfaceFont.system') },
    { value: 'segoe' as const, label: t('appearance.interfaceFont.segoe') },
  ]);
  const codeFontOptions = createMemo(() => [
    { value: 'jetbrains-mono' as const, label: t('appearance.codeFont.jetbrainsMono') },
    { value: 'cascadia-code' as const, label: t('appearance.codeFont.cascadiaCode') },
    { value: 'consolas' as const, label: t('appearance.codeFont.consolas') },
  ]);
  const fontWeightOptions = createMemo(() => [
    { value: 'regular' as const, label: t('appearance.interfaceFontWeight.regular') },
    { value: 'balanced' as const, label: t('appearance.interfaceFontWeight.balanced') },
    { value: 'strong' as const, label: t('appearance.interfaceFontWeight.strong') },
  ]);
  const languageOptions = createMemo(() => [
    { value: 'en' as const, label: t('appearance.language.en') },
    { value: 'zh-Hans' as const, label: t('appearance.language.zhHans') },
    { value: 'zh-Hant' as const, label: t('appearance.language.zhHant') },
    { value: 'ja' as const, label: t('appearance.language.ja') },
  ]);
  const timeFormatOptions = createMemo(() => [
    { value: '24h' as const, label: t('appearance.timeFormat.24h') },
    { value: '12h' as const, label: t('appearance.timeFormat.12h') },
  ]);
  const chatWidthOptions = createMemo(() => [
    { value: 'default' as const, label: t('appearance.chatWidth.default') },
    { value: 'wider' as const, label: t('appearance.chatWidth.wider') },
    { value: 'full' as const, label: t('appearance.chatWidth.full') },
  ]);
  const motionOptions = createMemo(() => [
    { value: 'system' as const, label: t('appearance.reduceMotion.system') },
    { value: 'on' as const, label: t('appearance.reduceMotion.on') },
  ]);
  const contrastOptions = createMemo(() => [
    { value: 'system' as const, label: t('appearance.highContrast.system') },
    { value: 'on' as const, label: t('appearance.highContrast.on') },
  ]);

  return (
    <div class="flex flex-col text-fg-primary font-ui">
      <Show when={loadError()}>
        {(message) => (
          <div class="pb-4">
            <InlineAlert
              message={message()}
              action={
                <Button size="xs" variant="secondary" onClick={() => void props.session.load()}>
                  {t('appearance.retry')}
                </Button>
              }
            />
          </div>
        )}
      </Show>

      <Show
        when={view() === 'themes'}
        fallback={
          <>
            <PropertyGroup label={t('appearance.themeHeading')}>
              <PropertyRow
                label={currentThemeName()}
                description={currentThemeDescription()}
                settingId="appearance.theme"
                leading={
                  <div class="ura-appearance-theme-thumb">
                    <ThemeSwatchPreview palette={activePalette()} size="icon" />
                  </div>
                }
              >
                <Button
                  variant="secondary"
                  disabled={!ready() || picking()}
                  loading={busyFor('import') && props.session.busy() === 'import'}
                  error={
                    pickerFailed() ? t('appearance.error.operationFailed') : errorFor('import')
                  }
                  onClick={() => void importFile()}
                >
                  {t('appearance.importVscodeTheme')}
                </Button>
                <Button variant="primary" onClick={() => setView('themes')}>
                  {t('appearance.browseThemes')}
                </Button>
              </PropertyRow>
            </PropertyGroup>

            <PropertyGroup label={t('appearance.density.heading')} layout="grid">
              <PropertyRow
                label={t('appearance.interfaceFont.label')}
                settingId="appearance.interfaceFont"
              >
                <div class="ura-prop-field-row">
                  <Select
                    label={t('appearance.interfaceFont.label')}
                    hideLabel
                    value={settings().interfaceFont}
                    options={interfaceFontOptions()}
                    disabled={!ready()}
                    error={errorFor('interfaceFont')}
                    onChange={(interfaceFont) => save('interfaceFont', { interfaceFont })}
                  />
                  <button
                    type="button"
                    class="ura-prop-reset-btn"
                    aria-label={`${t('appearance.resetDefault')}: ${t('appearance.interfaceFont.label')}`}
                    data-tooltip={t('appearance.resetDefault')}
                    disabled={
                      !ready() ||
                      settings().interfaceFont === DEFAULT_APPEARANCE_SETTINGS.interfaceFont
                    }
                    onClick={() =>
                      save('interfaceFont', {
                        interfaceFont: DEFAULT_APPEARANCE_SETTINGS.interfaceFont,
                      })
                    }
                  >
                    <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
                  </button>
                </div>
              </PropertyRow>

              <PropertyRow label={t('appearance.codeFont.label')} settingId="appearance.codeFont">
                <div class="ura-prop-field-row">
                  <Select
                    label={t('appearance.codeFont.label')}
                    hideLabel
                    value={settings().codeFont}
                    options={codeFontOptions()}
                    disabled={!ready()}
                    error={errorFor('codeFont')}
                    onChange={(codeFont) => save('codeFont', { codeFont })}
                  />
                  <button
                    type="button"
                    class="ura-prop-reset-btn"
                    aria-label={`${t('appearance.resetDefault')}: ${t('appearance.codeFont.label')}`}
                    data-tooltip={t('appearance.resetDefault')}
                    disabled={
                      !ready() || settings().codeFont === DEFAULT_APPEARANCE_SETTINGS.codeFont
                    }
                    onClick={() =>
                      save('codeFont', { codeFont: DEFAULT_APPEARANCE_SETTINGS.codeFont })
                    }
                  >
                    <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
                  </button>
                </div>
              </PropertyRow>

              <PropertyRow
                label={t('appearance.interfaceFontSize.label')}
                settingId="appearance.interfaceFontSize"
              >
                <NumberStepper
                  ariaLabel={t('appearance.interfaceFontSize.label')}
                  value={settings().interfaceFontSize}
                  min={80}
                  max={150}
                  step={5}
                  unit="%"
                  defaultValue={DEFAULT_APPEARANCE_SETTINGS.interfaceFontSize}
                  resetLabel={`${t('appearance.resetDefault')}: ${t('appearance.interfaceFontSize.label')}`}
                  disabled={!ready()}
                  error={errorFor('interfaceFontSize')}
                  onChange={(interfaceFontSize) => save('interfaceFontSize', { interfaceFontSize })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.chatFontSize.label')}
                settingId="appearance.chatFontSize"
              >
                <NumberStepper
                  ariaLabel={t('appearance.chatFontSize.label')}
                  value={settings().chatFontSize}
                  min={80}
                  max={150}
                  step={5}
                  unit="%"
                  defaultValue={DEFAULT_APPEARANCE_SETTINGS.chatFontSize}
                  resetLabel={`${t('appearance.resetDefault')}: ${t('appearance.chatFontSize.label')}`}
                  disabled={!ready()}
                  error={errorFor('chatFontSize')}
                  onChange={(chatFontSize) => save('chatFontSize', { chatFontSize })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.interfaceFontWeight.label')}
                info={t('appearance.interfaceFontWeight.info')}
                settingId="appearance.interfaceFontWeight"
              >
                <SegmentedControl
                  variant="accent"
                  ariaLabel={t('appearance.interfaceFontWeight.label')}
                  options={fontWeightOptions()}
                  value={settings().interfaceFontWeight}
                  disabled={!ready()}
                  error={errorFor('interfaceFontWeight')}
                  onChange={(interfaceFontWeight) =>
                    save('interfaceFontWeight', { interfaceFontWeight })
                  }
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.terminalFontSize.label')}
                settingId="appearance.terminalFontSize"
              >
                <NumberStepper
                  ariaLabel={t('appearance.terminalFontSize.label')}
                  value={settings().terminalFontSize}
                  min={10}
                  max={24}
                  step={1}
                  unit="px"
                  defaultValue={DEFAULT_APPEARANCE_SETTINGS.terminalFontSize}
                  resetLabel={`${t('appearance.resetDefault')}: ${t('appearance.terminalFontSize.label')}`}
                  disabled={!ready()}
                  error={errorFor('terminalFontSize')}
                  onChange={(terminalFontSize) => save('terminalFontSize', { terminalFontSize })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.spacingDensity.label')}
                settingId="appearance.spacingDensity"
              >
                <NumberStepper
                  ariaLabel={t('appearance.spacingDensity.label')}
                  value={settings().spacingDensity}
                  min={80}
                  max={120}
                  step={5}
                  unit="%"
                  defaultValue={DEFAULT_APPEARANCE_SETTINGS.spacingDensity}
                  resetLabel={`${t('appearance.resetDefault')}: ${t('appearance.spacingDensity.label')}`}
                  disabled={!ready()}
                  error={errorFor('spacingDensity')}
                  onChange={(spacingDensity) => save('spacingDensity', { spacingDensity })}
                />
              </PropertyRow>
            </PropertyGroup>

            <PropertyGroup label={t('appearance.localization.heading')} layout="grid">
              <PropertyRow
                label={t('appearance.language.label')}
                info={t('appearance.language.info')}
                settingId="appearance.language"
              >
                <Select
                  label={t('appearance.language.label')}
                  hideLabel
                  value={settings().locale}
                  options={languageOptions()}
                  disabled={!ready()}
                  error={errorFor('locale')}
                  onChange={(locale) => save('locale', { locale })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.timeFormat.label')}
                settingId="appearance.timeFormat"
              >
                <Select
                  label={t('appearance.timeFormat.label')}
                  hideLabel
                  value={settings().timeFormat}
                  options={timeFormatOptions()}
                  disabled={!ready()}
                  error={errorFor('timeFormat')}
                  onChange={(timeFormat) => save('timeFormat', { timeFormat })}
                />
              </PropertyRow>
            </PropertyGroup>

            <PropertyGroup label={t('appearance.reading.heading')}>
              <PropertyRow
                label={t('appearance.chatWidth.label')}
                info={t('appearance.chatWidth.info')}
                settingId="appearance.chatWidth"
              >
                <SegmentedControl
                  variant="accent"
                  ariaLabel={t('appearance.chatWidth.label')}
                  options={chatWidthOptions()}
                  value={settings().chatWidth}
                  disabled={!ready()}
                  error={errorFor('chatWidth')}
                  onChange={(chatWidth) => save('chatWidth', { chatWidth })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.followStreaming.label')}
                info={t('appearance.followStreaming.info')}
                settingId="appearance.followStreaming"
              >
                <Switch
                  ariaLabel={t('appearance.followStreaming.label')}
                  checked={settings().followStreaming}
                  disabled={!ready()}
                  error={errorFor('followStreaming')}
                  onChange={(followStreaming) => save('followStreaming', { followStreaming })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.collapseLongUserMessages.label')}
                settingId="appearance.collapseLongUserMessages"
              >
                <Switch
                  ariaLabel={t('appearance.collapseLongUserMessages.label')}
                  checked={settings().collapseLongUserMessages}
                  disabled={!ready()}
                  error={errorFor('collapseLongUserMessages')}
                  onChange={(collapseLongUserMessages) =>
                    save('collapseLongUserMessages', { collapseLongUserMessages })
                  }
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.stickyUserHeader.label')}
                settingId="appearance.stickyUserHeader"
              >
                <Switch
                  ariaLabel={t('appearance.stickyUserHeader.label')}
                  checked={settings().stickyUserHeader}
                  disabled={!ready()}
                  error={errorFor('stickyUserHeader')}
                  onChange={(stickyUserHeader) => save('stickyUserHeader', { stickyUserHeader })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.promptNavigator.label')}
                settingId="appearance.promptNavigator"
              >
                <Switch
                  ariaLabel={t('appearance.promptNavigator.label')}
                  checked={settings().promptNavigator}
                  disabled={!ready()}
                  error={errorFor('promptNavigator')}
                  onChange={(promptNavigator) => save('promptNavigator', { promptNavigator })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.inlineAssistantActions.label')}
                info={t('appearance.inlineAssistantActions.info')}
                settingId="appearance.inlineAssistantActions"
              >
                <Switch
                  ariaLabel={t('appearance.inlineAssistantActions.label')}
                  checked={settings().inlineAssistantActions}
                  disabled={!ready()}
                  error={errorFor('inlineAssistantActions')}
                  onChange={(inlineAssistantActions) =>
                    save('inlineAssistantActions', { inlineAssistantActions })
                  }
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.visualResponses.label')}
                info={t('appearance.visualResponses.info')}
                settingId="appearance.visualResponses"
              >
                <Switch
                  ariaLabel={t('appearance.visualResponses.label')}
                  checked={settings().visualResponses}
                  disabled={!ready()}
                  error={errorFor('visualResponses')}
                  onChange={(visualResponses) => save('visualResponses', { visualResponses })}
                />
              </PropertyRow>

              <PropertyRow
                label={t('appearance.activeTurnSendMode.label')}
                info={t('appearance.activeTurnSendMode.info')}
                settingId="appearance.activeTurnSendMode"
              >
                <SegmentedControl
                  compact
                  ariaLabel={t('appearance.activeTurnSendMode.label')}
                  value={settings().activeTurnSendMode ?? 'steer'}
                  disabled={!ready()}
                  error={errorFor('activeTurnSendMode')}
                  onChange={(activeTurnSendMode) =>
                    save('activeTurnSendMode', {
                      activeTurnSendMode: activeTurnSendMode as 'steer' | 'queue',
                    })
                  }
                  options={[
                    { value: 'steer', label: t('chat.composer.queueMode.steer') },
                    { value: 'queue', label: t('chat.composer.queueMode.queue') },
                  ]}
                />
              </PropertyRow>
            </PropertyGroup>

            <PropertyGroup
              label={t('appearance.a11y.heading')}
              actions={
                <Show when={props.resolved.forcedColors}>
                  <Tooltip content={t('appearance.forcedColorsHelp')}>
                    {(trigger) => (
                      <span
                        role="note"
                        aria-describedby={trigger['aria-describedby']}
                        onMouseEnter={trigger.onMouseEnter}
                        onMouseLeave={trigger.onMouseLeave}
                        onFocusIn={trigger.onFocus}
                        onFocusOut={trigger.onBlur}
                      >
                        <Badge tone="info" interactive>
                          {t('appearance.forcedColorsActive')}
                        </Badge>
                      </span>
                    )}
                  </Tooltip>
                </Show>
              }
            >
              <PropertyRow
                label={t('appearance.reduceMotion.label')}
                settingId="appearance.reduceMotion"
              >
                <SegmentedControl
                  variant="accent"
                  ariaLabel={t('appearance.reduceMotion.label')}
                  options={motionOptions()}
                  value={settings().reduceMotion}
                  disabled={!ready()}
                  error={errorFor('reduceMotion')}
                  onChange={(reduceMotion) => save('reduceMotion', { reduceMotion })}
                />
              </PropertyRow>
              <PropertyRow
                label={t('appearance.highContrast.label')}
                settingId="appearance.highContrast"
              >
                <SegmentedControl
                  variant="accent"
                  ariaLabel={t('appearance.highContrast.label')}
                  options={contrastOptions()}
                  value={settings().highContrast}
                  disabled={!ready()}
                  error={errorFor('highContrast')}
                  onChange={(highContrast) => save('highContrast', { highContrast })}
                />
              </PropertyRow>
              <PropertyRow
                label={t('appearance.reduceTransparency.label')}
                settingId="appearance.reduceTransparency"
              >
                <Switch
                  ariaLabel={t('appearance.reduceTransparency.label')}
                  checked={settings().reduceTransparency}
                  disabled={!ready()}
                  error={errorFor('reduceTransparency')}
                  onChange={(reduceTransparency) =>
                    save('reduceTransparency', { reduceTransparency })
                  }
                />
              </PropertyRow>
            </PropertyGroup>
          </>
        }
      >
        <div class="ura-appearance-themes">
          <div class="ura-appearance-toolbar">
            <SegmentedControl
              variant="accent"
              ariaLabel={t('appearance.mode.label')}
              options={modeOptions()}
              value={settings().mode}
              disabled={!ready()}
              error={errorFor('mode')}
              onChange={(mode) => save('mode', { mode })}
            />
            <div class="ura-appearance-toolbar-actions">
              <Button
                variant="secondary"
                disabled={!ready()}
                loading={props.session.busy() === 'scan'}
                loadingLabel={t('appearance.scanning')}
                error={errorFor('scan')}
                onClick={rescan}
              >
                {t('appearance.rescan')}
              </Button>
              <Button
                variant="primary"
                disabled={!ready() || picking()}
                loading={busyFor('import') && props.session.busy() === 'import'}
                error={pickerFailed() ? t('appearance.error.operationFailed') : errorFor('import')}
                onClick={() => void importFile()}
              >
                {t('appearance.importFile')}
              </Button>
            </div>
          </div>

          <figure class="ura-appearance-hero">
            <ThemeSwatchPreview palette={activePalette()} size="hero" label={heroCaption()} />
            <figcaption class="ura-appearance-hero-caption" aria-hidden="true">
              {heroCaption()}
            </figcaption>
          </figure>

          <section class="ura-appearance-section" aria-label={t('appearance.themes.title')}>
            <SegmentedControl
              variant="accent"
              compact
              ariaLabel={t('appearance.themes.listTabs')}
              options={listTabOptions()}
              value={listTab()}
              onChange={setListTab}
            />
            <ChoiceCardGrid
              ariaLabel={
                listTab() === 'light'
                  ? t('appearance.lightSlot.label')
                  : t('appearance.darkSlot.label')
              }
              value={slotValue(listTab(), listTabItems())}
              items={listTabItems().map((item) =>
                item.id === slotValue(listTab(), listTabItems()) && listTab() === activeSlot()
                  ? {
                      ...item,
                      badges: [
                        ...(item.badges ?? []),
                        { label: t('appearance.themes.active'), tone: 'success' as const },
                      ],
                    }
                  : item,
              )}
              disabled={!ready()}
              busyId={
                busyFor(listTab()) ? (pendingId() ?? slotValue(listTab(), listTabItems())) : null
              }
              onChange={(id) => chooseSlot(listTab(), id)}
            />
            <Show when={errorFor(listTab())}>
              {(message) => (
                <p role="alert" class="ura-appearance-slot-error">
                  {message()}
                </p>
              )}
            </Show>
          </section>
        </div>
      </Show>
    </div>
  );
}
