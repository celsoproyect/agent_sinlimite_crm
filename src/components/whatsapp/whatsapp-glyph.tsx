// The official WhatsApp glyph (public/brand/whatsapp-glyph*.svg, from
// Meta's WhatsApp Brand Resource Center, unmodified). Only to identify the
// WhatsApp connection; never as our logo and never larger than the title.

const GLYPH_GREEN = '/brand/whatsapp-glyph.svg';
const GLYPH_WHITE = '/brand/whatsapp-glyph-white.svg';

/** The green glyph as an image (32px next to the title by default). */
export function WhatsAppGlyph({ size = 32, alt = 'WhatsApp', className }: { size?: number; alt?: string; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={GLYPH_GREEN} width={size} height={size} alt={alt} className={className} draggable={false} />
  );
}

/**
 * The glyph's shape in the surrounding text color (CSS mask over the
 * official white glyph), so it stays white on white-text buttons and dark
 * on themes whose button text is dark. Decorative: the label says WhatsApp.
 */
export function WhatsAppGlyphMask({ className }: { className?: string }) {
  const mask = `url(${GLYPH_WHITE}) center / contain no-repeat`;
  return (
    <span
      aria-hidden="true"
      data-glyph="whatsapp"
      className={className}
      style={{ display: 'inline-block', backgroundColor: 'currentColor', mask, WebkitMask: mask }}
    />
  );
}
