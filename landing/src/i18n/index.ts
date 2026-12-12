import { en } from './en';
import { ptBR } from './pt-BR';
import type { Dictionary, Locale } from './types';

export const locales: Locale[] = ['en', 'pt-BR'];
export const defaultLocale: Locale = 'en';

const dictionaries: Record<Locale, Dictionary> = {
  en,
  'pt-BR': ptBR,
};

export function getDictionary(locale: Locale): Dictionary {
  return dictionaries[locale];
}

export function toLocale(value: string | undefined): Locale {
  return value === 'pt-BR' ? 'pt-BR' : 'en';
}

export function localePath(locale: Locale): string {
  return locale === 'en' ? '/' : `/${locale}/`;
}

export function alternateLocale(locale: Locale): Locale {
  return locale === 'en' ? 'pt-BR' : 'en';
}

export type { AppTab, Dictionary, Locale, NewsItem } from './types';
