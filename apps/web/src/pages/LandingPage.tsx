import { Link } from "react-router-dom";
import BrandMark from "../components/BrandMark.js";
import LegalLinks from "../components/LegalLinks.js";
import { detectLocale } from "../lib/locale.js";
import type { Locale } from "../lib/locale.js";
import { btnPrimary, btnSecondary } from "../lib/ui.js";

const SOURCE_URL = "https://github.com/Lezrock1/TheActuallySocialSocialMedia";

const copy: Record<Locale, {
  eyebrow: string;
  title: string;
  lead: string;
  create: string;
  login: string;
  source: string;
  points: { title: string; text: string }[];
}> = {
  en: {
    eyebrow: "Open source. Ad-free. Made in Europe.",
    title: "Social media that respects your attention.",
    lead: "Chat, share moments and stay close to the people who matter, without ads.",
    create: "Create account",
    login: "Log in",
    source: "Source code",
    points: [
      { title: "No ads", text: "Nothing in InTouch is built to sell your attention." },
      { title: "Private by design", text: "Chats, Snaps and calls are end-to-end encrypted. You choose who sees your posts and stories." },
      { title: "Open source", text: "The code is public under AGPL-3.0, so you can check how InTouch works." },
    ],
  },
  de: {
    eyebrow: "Open Source. Werbefrei. Made in Europe.",
    title: "Soziale Medien, die deine Aufmerksamkeit respektieren.",
    lead: "Chatte, teile Momente und bleib den Menschen nah, die dir wichtig sind. Ohne Werbung.",
    create: "Konto erstellen",
    login: "Anmelden",
    source: "Quellcode",
    points: [
      { title: "Keine Werbung", text: "Nichts in InTouch ist darauf ausgelegt, deine Aufmerksamkeit zu verkaufen." },
      { title: "Privat von Anfang an", text: "Chats, Snaps und Anrufe sind Ende-zu-Ende-verschlüsselt. Du bestimmst, wer deine Beiträge und Storys sieht." },
      { title: "Open Source", text: "Der Code ist öffentlich (AGPL-3.0). So kannst du selbst prüfen, wie InTouch funktioniert." },
    ],
  },
};

export default function LandingPage() {
  const locale = detectLocale();
  const text = copy[locale];

  return (
    <main className="landing" lang={locale}>
      <header className="landing-bar">
        <BrandMark />
        <Link to="/login" className="landing-login">{text.login}</Link>
      </header>
      <section className="landing-hero" aria-labelledby="landing-title">
        <p className="landing-eyebrow">{text.eyebrow}</p>
        <h1 id="landing-title" className="landing-title">{text.title}</h1>
        <p className="landing-lead">{text.lead}</p>
        <div className="landing-actions">
          <Link to="/register" className={`${btnPrimary} landing-action`}>{text.create}</Link>
          <Link to="/login" className={`${btnSecondary} landing-action`}>{text.login}</Link>
        </div>
        <p className="landing-tagline">Your data. Your attention. Your choice.</p>
      </section>
      <ul className="landing-points">
        {text.points.map((point) => (
          <li key={point.title}>
            <h2>{point.title}</h2>
            <p>{point.text}</p>
          </li>
        ))}
      </ul>
      <footer className="landing-footer">
        <LegalLinks locale={locale} />
        <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{text.source}</a>
      </footer>
    </main>
  );
}
