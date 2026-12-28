import { autorun } from 'mobx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStorage } from '../libs/localStorage';
import { i18n, onLanguageChanged, t } from './index';
import { LANGUAGE_LAYERS } from './layers';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.setLanguage('en', false);
});

describe('language selection', () => {
  it('loads the saved language and pack before boot without loading unrelated catalogues', async () => {
    vi.spyOn(LocalStorage, 'load').mockReturnValue('zh');
    const write = vi.spyOn(LocalStorage, 'save');
    const loads = LANGUAGE_LAYERS.flatMap(choice =>
      'load' in choice ? [{ code: choice.code, spy: vi.spyOn(choice, 'load') }] : []
    );
    await i18n.initialize();
    expect(loads.filter(c => c.spy.mock.calls.length).map(c => c.code)).toEqual(['zh']);
    expect(t('preloader.serverSetup')).toBe('服务器设置');
    expect(i18n.dataPack?.folder).toBe('Chi');
    expect(write).not.toHaveBeenCalled();
  });

  it('matches browser languages in order if a saved choice is no longer supported', async () => {
    vi.spyOn(LocalStorage, 'load').mockReturnValue('xx');
    vi.stubGlobal('navigator', { languages: ['xx', 'pt-BR'], language: 'zh' });
    await i18n.initialize();
    expect(i18n.language).toBe('pt');
    expect(i18n.dataPack?.folder).toBe('Por');
  });

  it('commits only the latest request and redraws the translation with its own data pack', async () => {
    const notify = vi.fn();
    const unsubscribe = onLanguageChanged(notify);
    const write = vi.spyOn(LocalStorage, 'save');
    const seen: string[] = [];
    const stop = autorun(() => { seen.push(t('preloader.serverSetup') + '/' + i18n.dataPack?.folder); });
    try {
      await Promise.all([i18n.setLanguage('es'), i18n.setLanguage('zh')]);
      expect(seen).toEqual(['Server Setup/Eng', '服务器设置/Chi']);
      expect(write.mock.calls).toEqual([['mu_language', 'zh']]);
      expect(notify.mock.calls).toEqual([['zh']]);
    } finally {
      stop();
      unsubscribe();
    }
  });

  it('cancels a pending switch when the original language is reselected', async () => {
    await Promise.all([i18n.setLanguage('pt'), i18n.setLanguage('en')]);
    expect(i18n.language).toBe('en');
  });

  it('keeps a working language on a failed load and accepts a later retry', async () => {
    const zh = LANGUAGE_LAYERS.find(l => l.code === 'zh')!;
    if (!('load' in zh)) throw Error('Expected lazy Chinese catalogue');
    const write = vi.spyOn(LocalStorage, 'save');
    vi.spyOn(zh, 'load').mockRejectedValueOnce(new Error('unavailable'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await i18n.setLanguage('zh');
    expect(i18n.language).toBe('en');
    expect(write).not.toHaveBeenCalled();
    await i18n.setLanguage('zh');
    expect(i18n.language).toBe('zh');
  });
});
