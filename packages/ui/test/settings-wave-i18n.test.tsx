import { describe, expect, test } from 'bun:test';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { JA_CATALOG } from '../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../src/i18n/locales/zh-Hant';

const WAVE_KEYS = [
  'providers.card.configure',
  'providers.card.modelsCount',
  'providers.card.api',
  'providers.card.iam',
  'providers.card.subscription',
  'providers.auth.subscription',
  'providers.detail.subscriptionNote',
  'providers.enable.label',
  'providers.enable.enable',
  'providers.enable.disable',
  'providers.enable.failed',
  'providers.grid.active',
  'providers.grid.disabled',
  'providers.detail.connection',
  'providers.detail.identity',
  'providers.detail.localNoKey',
  'providers.detail.iamNote',
  'providers.detail.typeBuiltin',
  'providers.detail.typeCustom',
  'providers.detail.modelsEnabled',
  'providers.detail.autoFill',
  'providers.detail.findModels',
  'providers.detail.addModel',
  'providers.detail.modelName',
  'providers.detail.modelContext',
  'providers.detail.modelEnabled',
  'providers.model.edit',
  'providers.model.apply',
  'providers.model.maxOutput',
  'providers.model.reasoningLevels',
  'providers.model.inputCaps',
  'providers.model.outputCaps',
  'providers.model.imageGen',
  'providers.model.toolCalls',
  'providers.model.modalityText',
  'providers.model.modalityImage',
  'providers.model.modalityAudio',
  'providers.model.modalityVideo',
  'providers.model.modalityPdf',
  'providers.model.ctxOut',
  'providers.model.ctxOnly',
  'providers.detail.duplicate',
  'providers.binding.multiHint',
  'providers.binding.noneInstalled',
  'settings.unsaved.saveContinue',
  'settings.unsaved.stay',
  'settings.unsaved.barLabel',
  'settings.unsaved.saveChanges',
  'harnesses.action.scan',
  'harnesses.action.addCustom',
  'harnesses.action.connect',
  'harnesses.action.install',
  'harnesses.action.probe',
  'harnesses.action.reorder',
  'harnesses.field.command',
  'harnesses.field.args',
  'harnesses.field.version',
  'harnesses.state.ready',
  'harnesses.state.signIn',
  'harnesses.state.notInstalled',
  'harnesses.custom.title',
  'harnesses.custom.id',
  'harnesses.custom.name',
  'harnesses.custom.command',
  'harnesses.custom.args',
  'providers.add.button',
  'providers.binding.directDescription',
  'providers.binding.harnessDescription',
  'providers.binding.readOnly',
  'providers.endpoint.assignedHarnesses',
  'providers.catalog.search',
  'providers.catalog.heading',
  'providers.catalog.custom',
  'providers.catalog.open',
  'providers.catalog.empty',
  'harnesses.header.picker',
  'harnesses.roster.name',
  'harnesses.roster.providers',
  'harnesses.roster.noProviders',
  'harnesses.roster.stateBlocked',
] as const;

const LOCALES: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
  ['en', EN_CATALOG],
  ['zh-Hans', ZH_HANS_CATALOG],
  ['zh-Hant', ZH_HANT_CATALOG],
  ['ja', JA_CATALOG],
];

describe('settings wave locale parity', () => {
  for (const [locale, catalog] of LOCALES) {
    test(`${locale} defines every wave key with a non-empty string`, () => {
      for (const key of WAVE_KEYS) {
        const value = catalog[key];
        expect(typeof value, `${locale} is missing ${key}`).toBe('string');
        expect(value?.trim(), `${locale} has an empty ${key}`).toBeTruthy();
      }
    });
  }
});
