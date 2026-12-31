import { Link } from "react-router-dom";
import type { Locale } from "../lib/locale.js";

const labels = {
  en: { privacy: "Privacy", community: "Community rules", imprint: "Operator and contact" },
  de: { privacy: "Datenschutz", community: "Community-Regeln", imprint: "Impressum und Kontakt" },
};

export default function LegalLinks({ locale = "en" }: { locale?: Locale }) {
  const text = labels[locale];
  return <nav aria-label="InTouch information" className="mt-4 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
    <Link className="hover:underline" to="/privacy">{text.privacy}</Link>
    <Link className="hover:underline" to="/community">{text.community}</Link>
    <Link className="hover:underline" to="/imprint">{text.imprint}</Link>
  </nav>;
}
