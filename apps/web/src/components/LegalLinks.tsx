import { Link } from "react-router-dom";

export default function LegalLinks() {
  return <nav aria-label="InTouch information" className="mt-4 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
    <Link className="hover:underline" to="/privacy">Privacy</Link>
    <Link className="hover:underline" to="/community">Community rules</Link>
    <Link className="hover:underline" to="/imprint">Operator and contact</Link>
  </nav>;
}
