import NavBar from "../components/NavBar.js";
import PageHeader from "../components/PageHeader.js";
import { card } from "../lib/ui.js";

const bestPracticeItems = [
  "Use the updated app to send encrypted direct messages, group messages and Snaps.",
  "Compare security codes with the other participants through a trusted channel.",
  "Do not enter passwords, one-time codes, or other secrets into AI tools.",
  "Use a long unique password and do not reuse it on other websites.",
];

const protectedNowItems = [
  "New messages and Snaps use hybrid end-to-end encryption with ML-KEM-768 and X25519. Everyone needs an updated device to receive them.",
  "Connections use HTTPS (transport encryption).",
  "Sign-in uses an httpOnly session cookie (not readable by JavaScript).",
  "Rate limits protect login, registration, uploads, AI calls, and socket events against spam and brute-force attempts.",
  "Invitation checks run before expensive password hashing (better protection against CPU abuse).",
  "AI provider URLs are validated: no internal/private networks and no unsafe redirect chains.",
  "Personal AI API keys are encrypted at rest on the server.",
  "Block and privacy rules limit who can view your content or contact you.",
];

const missingItems = [
  "Older content keeps the protection it had when sent. Keep your original device keys to open older encrypted content.",
  "This encryption protects new content in transit and at rest. A compromised device key can expose content previously sent to that key.",
  "No two-factor authentication (2FA) yet.",
  "No device/session management page for revoking individual logins yet.",
  "When you send content to an AI provider, it leaves InTouch and follows that provider's policies.",
];

export default function SecuritySettingsPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-4 sm:py-8">
      <PageHeader title="Security" />
      <NavBar />
      <p className="mb-4 text-sm leading-5 text-gray-500">
        Quick overview of how to communicate as safely as possible in InTouch, and where current limits still exist.
      </p>

      <section className={`${card} mb-4`}>
        <h2 className="text-base font-semibold text-gray-900">How to communicate with maximum safety</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-gray-700">
          {bestPracticeItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className={`${card} mb-4`}>
        <h2 className="text-base font-semibold text-gray-900">What is currently protected</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-gray-700">
          {protectedNowItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold text-gray-900">What is not available yet (or only partially)</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-gray-700">
          {missingItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
