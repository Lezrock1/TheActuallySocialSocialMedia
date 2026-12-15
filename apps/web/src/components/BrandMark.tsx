export default function BrandMark({ compact = false }: { compact?: boolean }) {
  if (compact) return <span aria-hidden="true" className="brand-symbol" />;
  return <span className="brand-wordmark"><span aria-hidden="true" className="brand-symbol" />InTouch</span>;
}
