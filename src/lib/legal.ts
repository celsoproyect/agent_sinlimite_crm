// The legal owner of the product and its public legal pages. Meta's
// business verification and App Review compare these with the
// company's documents, so the app links to the same pages as the
// marketing site (website/). Spanish pages are the official text.

export const LEGAL_OWNER = 'Infra 360 TI SRL'
export const LEGAL_OWNER_TAX_ID = '132956168'
export const LEGAL_SITE_URL = 'https://agentesinlimite.com'
/** Public contact address (the website's footer). */
export const CONTACT_EMAIL = 'contacto@agentesinlimite.com'

export type LegalPage = 'privacy' | 'terms' | 'dataDeletion'

const PAGES: Record<'es' | 'en', Record<LegalPage, string>> = {
  es: { privacy: 'privacidad.html', terms: 'terminos.html', dataDeletion: 'eliminacion-datos.html' },
  en: { privacy: 'en/privacy.html', terms: 'en/terms.html', dataDeletion: 'en/data-deletion.html' },
}

/** Public URL of a legal page in the UI language (Spanish otherwise). */
export function legalUrl(page: LegalPage, locale: string): string {
  const pages = locale === 'en' ? PAGES.en : PAGES.es
  return `${LEGAL_SITE_URL}/${pages[page]}`
}
